import type { WikitextNode, WikitextSyntaxNode } from "../ast/model";
import type { NormalizeBlockBuilder, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import { trimInlinePieces, piecesFromNodes, normalizeInlinePieces } from "./inline";
import { childOfType, syntaxAttributes } from "./fields";

function cellContent(
  cell: WikitextSyntaxNode,
  buildBlocks: NormalizeBlockBuilder,
  depth: number,
): WikitextNode[] {
  const inner = childOfType(cell, "td-inner");
  if (!inner) {
    return [];
  }
  // 单元格首行与块级结构两侧的文字直接输出，续行按普通行规则分段。
  return buildBlocks(inner.children, inner.range[1], depth + 1, {
    cellFirstLine: true,
    blockGapParagraphs: false,
  });
}

function buildCell(
  context: NormalizeContext,
  cell: WikitextSyntaxNode,
  buildBlocks: NormalizeBlockBuilder,
  depth: number,
): WikitextNode {
  const subtype = typeof cell.props.subtype === "string" ? cell.props.subtype : "td";
  return {
    type: "tableCell",
    id: "",
    kind: subtype === "th" ? "th" : "td",
    attributes: syntaxAttributes(cell),
    children: cellContent(cell, buildBlocks, depth),
    ...nodeLocation(context, { syntax: cell }),
  };
}

function buildCaption(context: NormalizeContext, cell: WikitextSyntaxNode): WikitextNode {
  const inner = childOfType(cell, "td-inner");
  return {
    type: "tableCaption",
    id: "",
    attributes: syntaxAttributes(cell),
    children: normalizeInlinePieces(
      context,
      trimInlinePieces(piecesFromNodes(inner?.children ?? [], { textForTextNodes: true })),
    ),
    ...nodeLocation(context, { syntax: cell }),
  };
}

function buildRow(
  context: NormalizeContext,
  row: WikitextSyntaxNode | undefined,
  cells: readonly WikitextSyntaxNode[],
  buildBlocks: NormalizeBlockBuilder,
  depth: number,
): WikitextNode {
  const range: readonly [number, number] =
    cells.length > 0 ? [cells[0]!.range[0], cells[cells.length - 1]!.range[1]] : [0, 0];
  return {
    type: "tableRow",
    id: "",
    attributes: row ? syntaxAttributes(row) : [],
    children: cells.map((cell) => buildCell(context, cell, buildBlocks, depth)),
    ...(row
      ? nodeLocation(context, { syntax: row })
      : nodeLocation(context, { origin: { range } })),
  };
}

/** 注释与扩展标签内的 `{|`/`|}` 不是表格语法，统计前要跳过这些区间。 */
function maskRanges(node: WikitextSyntaxNode, ranges: Array<[number, number]>): void {
  for (const child of node.children) {
    if (child.type === "comment" || child.type === "ext") {
      ranges.push([child.range[0], child.range[1]]);
      continue;
    }
    maskRanges(child, ranges);
  }
}

function countTableMarkers(context: NormalizeContext, node: WikitextSyntaxNode): number {
  const masked: Array<[number, number]> = [];
  maskRanges(node, masked);
  masked.sort((a, b) => a[0] - b[0]);
  let opens = 0;
  let closes = 0;
  let cursor = node.range[0];
  const count = (start: number, end: number): void => {
    if (end <= start) {
      return;
    }
    const text = context.source.slice(start, end);
    opens += (text.match(/\{\|/gu) ?? []).length;
    closes += (text.match(/\|\}/gu) ?? []).length;
  };
  for (const [start, end] of masked) {
    if (start > cursor) {
      count(cursor, Math.min(start, node.range[1]));
    }
    cursor = Math.max(cursor, end);
  }
  count(cursor, node.range[1]);
  return opens > 1 && closes < opens ? opens - closes : 0;
}

export function normalizeTable(
  context: NormalizeContext,
  node: WikitextSyntaxNode,
  buildBlocks: NormalizeBlockBuilder,
  depth: number,
): WikitextNode {
  if (countTableMarkers(context, node) > 0) {
    const location = nodeLocation(context, { syntax: node });
    context.diagnostics.push({
      code: "NESTED_TABLE_UNSUPPORTED",
      stage: "parse",
      severity: "warning",
      message: "A nested wikitext table was degraded to a source card.",
      ...location,
    });
    return {
      type: "unknown",
      id: "",
      parserType: "table",
      value: context.source.slice(node.range[0], node.range[1]),
      block: true,
      reason: "nestedTableUnsupported",
      ...location,
    };
  }

  let caption: WikitextNode | undefined;
  const children: WikitextNode[] = [];
  let implicit: WikitextSyntaxNode[] = [];
  let explicitRow = false;

  // 散落正文保留在原行位置；HAST 按此顺序分配引用和外链编号后再移到表格之前。
  const collectInterstitial = (inter: WikitextSyntaxNode): void => {
    children.push(
      ...buildBlocks(inter.children, inter.range[1], depth + 1, {
        suppressParagraphs: true,
        blockGapParagraphs: false,
      }),
    );
  };

  const flushImplicit = (): void => {
    if (implicit.length > 0) {
      children.push(buildRow(context, undefined, implicit, buildBlocks, depth));
      implicit = [];
    }
  };

  for (const child of node.children) {
    if (child.type === "table-inter") {
      flushImplicit();
      collectInterstitial(child);
      continue;
    }
    if (child.type === "td" && child.props.subtype === "caption") {
      caption ??= buildCaption(context, child);
      continue;
    }
    if (child.type === "td") {
      implicit.push(child);
      continue;
    }
    if (child.type === "tr") {
      explicitRow = true;
      flushImplicit();
      const cells: WikitextSyntaxNode[] = [];
      for (const cell of child.children) {
        if (cell.type === "table-inter") {
          collectInterstitial(cell);
          continue;
        }
        if (cell.type !== "td") {
          continue;
        }
        if (cell.props.subtype === "caption") {
          caption ??= buildCaption(context, cell);
          continue;
        }
        cells.push(cell);
      }
      if (cells.length > 0) {
        children.push(buildRow(context, child, cells, buildBlocks, depth));
      }
    }
  }
  flushImplicit();
  if (!explicitRow && !children.some((child) => child.type === "tableRow")) {
    // 没有任何行标记的空表格（含只有 caption 的表格）生成一个空单元格。
    children.push({
      type: "tableRow",
      id: "",
      attributes: [],
      children: [{ type: "tableCell", id: "", kind: "td", attributes: [], children: [] }],
    });
  }

  return {
    type: "table",
    id: "",
    attributes: syntaxAttributes(node),
    children: [...(caption ? [caption] : []), ...children],
    ...nodeLocation(context, { syntax: node }),
  };
}
