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
      trimInlinePieces(context, piecesFromNodes(inner?.children ?? [], { textForTextNodes: true })),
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
  const range: readonly [number, number] = [
    row?.range[0] ?? cells[0]!.range[0],
    cells[cells.length - 1]!.range[1],
  ];
  return {
    type: "tableRow",
    id: "",
    attributes: row ? syntaxAttributes(row) : [],
    children: cells.map((cell) => buildCell(context, cell, buildBlocks, depth)),
    ...nodeLocation(context, { origin: { range, ...(row ? { syntaxId: row.id } : {}) } }),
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

  const children: WikitextNode[] = [];
  let cells: WikitextSyntaxNode[] = [];
  let rowSyntax: WikitextSyntaxNode | undefined;
  let explicitRow = false;

  // 散落正文保留在原行位置；HAST 按此顺序分配引用和外链编号后再移到表格之前。
  const collectInterstitial = (inter: WikitextSyntaxNode): void => {
    children.push(
      ...buildBlocks(inter.children, inter.range[1], depth + 1, {
        suppressParagraphs: "table",
        blockGapParagraphs: false,
      }),
    );
  };

  const flushRow = (): void => {
    if (cells.length > 0) {
      children.push(buildRow(context, rowSyntax, cells, buildBlocks, depth));
      cells = [];
      rowSyntax = undefined;
    }
  };

  const collect = (child: WikitextSyntaxNode): void => {
    if (child.type === "table-inter") {
      flushRow();
      collectInterstitial(child);
    } else if (child.type === "td") {
      if (child.props.subtype === "caption") {
        // 表题结束已有单元格的行；尚未开始的显式行仍保留其属性。
        flushRow();
        children.push(buildCaption(context, child));
      } else {
        cells.push(child);
      }
    }
  };

  for (const child of node.children) {
    if (child.type === "tr") {
      explicitRow = true;
      flushRow();
      rowSyntax = child;
      for (const cell of child.children) {
        collect(cell);
      }
      flushRow();
      rowSyntax = undefined;
    } else {
      collect(child);
    }
  }
  flushRow();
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
    children,
    ...nodeLocation(context, { syntax: node }),
  };
}
