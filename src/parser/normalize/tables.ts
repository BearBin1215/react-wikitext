import type { WikitextNode } from "../../ast/model";
import type { SyntaxRecord } from "../../syntax/model";
import type { NormalizeBlockBuilder, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import { childOfType, syntaxAttributes, syntaxText } from "./fields";

function buildCell(
  context: NormalizeContext,
  cell: SyntaxRecord,
  buildBlocks: NormalizeBlockBuilder,
  depth: number,
): WikitextNode {
  const inner = childOfType(cell, "td-inner");
  const caption = cell.props.subtype === "caption";
  const children = inner
    ? buildBlocks(inner.children, inner.range[1], depth + 1, {
        paragraphMode: caption ? "caption" : "cell",
        blockGapParagraphs: false,
      })
    : [];
  const common = {
    id: "",
    attributes: syntaxAttributes(cell),
    children,
    ...nodeLocation(context, { syntax: cell }),
  };
  return caption
    ? { type: "tableCaption", ...common }
    : { type: "tableCell", kind: cell.props.subtype === "th" ? "th" : "td", ...common };
}

function buildRow(
  context: NormalizeContext,
  row: SyntaxRecord | undefined,
  cells: readonly SyntaxRecord[],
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

/** 只检查本表的直属单元格和行间正文。内表由各自的归一化过程检查。 */
function hasUnclosedNestedTable(source: string, table: SyntaxRecord): boolean {
  const unclosed = table.children.at(-1)?.type !== "table-syntax";
  const check = (part: SyntaxRecord): boolean => {
    if (part.type === "table-inter") return unclosed && !!childOfType(part, "table");
    if (part.type !== "td") return false;
    const inner = childOfType(part, "td-inner");
    if (unclosed && childOfType(inner, "table")) return true;

    // 同行内表只检查单元格开头的原文，排除从上一格延续的链接标签。
    const first = inner?.children[0];
    if (first?.type === "link-label") return false;
    let text = first?.type === "text" ? syntaxText(first) : "";
    // `| {|` 的竖线会被当作属性分隔符，左花括号留在属性区间。
    const attrs = childOfType(part, "table-attrs");
    if (attrs && /^[ \t]*\{$/u.test(source.slice(...attrs.range))) text = "{|" + text;
    return /^[ \t]*\{\|/u.test(text) && !text.includes("|}");
  };
  return table.children.some((part) =>
    part.type === "tr" ? part.children.some(check) : check(part),
  );
}

export function normalizeTable(
  context: NormalizeContext,
  node: SyntaxRecord,
  buildBlocks: NormalizeBlockBuilder,
  depth: number,
): WikitextNode {
  if (hasUnclosedNestedTable(context.source, node)) {
    const { origin } = nodeLocation(context, { syntax: node });
    context.diagnostics.push({
      code: "NESTED_TABLE_UNSUPPORTED",
      stage: "parse",
      severity: "warning",
      message: "A nested wikitext table was degraded to a source card.",
      location: origin,
    });
    return {
      type: "unknown",
      id: "",
      parserType: "table",
      value: context.source.slice(node.range[0], node.range[1]),
      block: true,
      reason: "nestedTableUnsupported",
      origin,
    };
  }

  const children: WikitextNode[] = [];
  let cells: SyntaxRecord[] = [];
  let rowSyntax: SyntaxRecord | undefined;
  let explicitRow = false;

  // 散落正文保留在原行位置；HAST 按此顺序分配引用和外链编号后再移到表格之前。
  const collectInterstitial = (inter: SyntaxRecord): void => {
    children.push(
      ...buildBlocks(inter.children, inter.range[1], depth + 1, {
        paragraphMode: "tableInter",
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

  const collect = (child: SyntaxRecord): void => {
    if (child.type === "table-inter") {
      flushRow();
      collectInterstitial(child);
    } else if (child.type === "td") {
      if (child.props.subtype === "caption") {
        // 表题结束已有单元格的行；尚未开始的显式行仍保留其属性。
        flushRow();
        children.push(buildCell(context, child, buildBlocks, depth));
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
