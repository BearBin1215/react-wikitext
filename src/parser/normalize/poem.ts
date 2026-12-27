import type { WikitextAttribute } from "../../core/html";
import type { WikitextNode } from "../../ast/model";
import type { SyntaxRecord } from "../../syntax/model";
import type { NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import { normalizeInlinePieces, trimInlinePieces, type InlinePiece } from "./inline";
import { isBlockHtmlStart } from "./html";
import { normalizeHtmlBlock } from "./html-block";
import { tocChildren } from "./toc";
import { SYNTAX_ONLY_TYPES } from "./syntax-types";
import { decodeText, splitTextLines } from "./text";

const INDENT_CLASS = "mw-poem-indented";

/**
 * 行首冒号缩进或行首空格。
 * MediaWiki 的 `/^(:++)(.+)$/m` 使用占有量词，冒号串之后的第一个字符不能是冒号，
 * 且冒号后必须还有内容；行首空格换成不换行空格。
 */
const LINE_INDENT = /^(:+)(?=[^:])|^( +)/u;

/** 仅含四个短横线的行，其后的换行不转成换行元素。 */
const HR_ONLY_LINE = /^----$/u;

/** 诗行：`br` 表示本行之后的换行是否转成 `<br>`。 */
interface PoemLine {
  readonly start: number;
  readonly end: number;
  readonly br: boolean;
}

const POEM_BREAK_CONTAINERS = new Set([
  "definitionDescription",
  "definitionTerm",
  "htmlElement",
  "listItem",
  "paragraph",
  "tableCell",
]);

function hasLineBoundary(node: WikitextNode, end: number): boolean {
  if (node.origin?.end === end) return true;
  return "children" in node && node.children.some((child) => hasLineBoundary(child, end));
}

function splitPoemText(
  node: WikitextNode,
  line: PoemLine,
  source: string,
): WikitextNode[] | undefined {
  if (node.type === "text" && node.origin && source[line.end] === "\n") {
    const { origin } = node;
    if (
      origin.start < line.end &&
      origin.end > line.end &&
      decodeText(source.slice(origin.start, origin.end)) === node.value
    ) {
      const afterNewline = line.end + 1;
      const before = decodeText(source.slice(origin.start, line.end));
      const after = decodeText(source.slice(afterNewline, origin.end));
      return [
        ...(before
          ? [{ ...node, id: "", value: before, origin: { ...origin, end: line.end } }]
          : []),
        { type: "lineBreak", id: "" },
        { type: "text", id: "", value: "\n" },
        ...(after
          ? [{ ...node, id: "", value: after, origin: { ...origin, start: afterNewline } }]
          : []),
      ];
    }
  }
  if (!("children" in node)) return undefined;
  for (const [index, child] of node.children.entries()) {
    const split = splitPoemText(child, line, source);
    if (!split) continue;
    return [
      {
        ...node,
        children: [...node.children.slice(0, index), ...split, ...node.children.slice(index + 1)],
      } as WikitextNode,
    ];
  }
  return undefined;
}

function insertPoemBreak(node: WikitextNode, line: PoemLine): WikitextNode | undefined {
  if (!("children" in node)) return undefined;
  const children = node.children;
  for (const [index, child] of children.entries()) {
    if (!hasLineBoundary(child, line.end)) continue;
    const updated = insertPoemBreak(child, line);
    if (updated) {
      return {
        ...node,
        children: children.map((item, childIndex) => (childIndex === index ? updated : item)),
      } as WikitextNode;
    }
  }
  if (!POEM_BREAK_CONTAINERS.has(node.type)) {
    return undefined;
  }
  const index = children.findIndex((child) => child.origin && child.origin.start > line.end);
  const at = index < 0 ? children.length : index;
  return {
    ...node,
    children: [
      ...children.slice(0, at),
      { type: "lineBreak", id: "" },
      { type: "text", id: "", value: "\n" },
      ...children.slice(at),
    ],
  } as WikitextNode;
}

function addPoemBreak(source: string, nodes: WikitextNode[], line: PoemLine): void {
  for (const [index, node] of nodes.entries()) {
    const split = splitPoemText(node, line, source);
    if (split) {
      nodes.splice(index, 1, ...split);
      return;
    }
  }
  for (const [index, node] of nodes.entries()) {
    if (!hasLineBoundary(node, line.end)) continue;
    const updated = insertPoemBreak(node, line);
    if (updated) {
      nodes[index] = updated;
      return;
    }
  }
}

function listMarkerOnLine(
  children: readonly SyntaxRecord[],
  line: PoemLine,
  start: number,
): number {
  for (let i = start; i < children.length; i++) {
    const child = children[i]!;
    if (child.range[0] >= line.end) break;
    if (child.type === "list" && child.range[0] >= line.start) return i;
  }
  return -1;
}

function headingLine(
  context: NormalizeContext,
  children: readonly SyntaxRecord[],
  line: PoemLine,
  depth: number,
  limit: number,
): WikitextNode | undefined {
  const raw = context.source.slice(line.start, line.end);
  const match = /^(={1,6})[ \t]*(.+?)[ \t]*\1[ \t]*$/u.exec(raw);
  if (!match) return undefined;

  const title = match[2]!.trim();
  const titleOffset = raw.indexOf(title, match[1]!.length);
  const titleStart = line.start + titleOffset;
  const titleEnd = titleStart + title.length;
  const pieces: InlinePiece[] = [];
  for (const child of children) {
    if (child.range[1] <= titleStart) continue;
    if (child.range[0] >= titleEnd) break;
    if (child.type === "text") {
      const start = Math.max(child.range[0], titleStart);
      const end = Math.min(child.range[1], titleEnd);
      if (start < end) {
        pieces.push({
          kind: "syntax",
          syntax: child,
          text: context.source.slice(start, end),
          start,
        });
      }
    } else if (child.range[0] >= titleStart && child.range[1] <= titleEnd) {
      pieces.push({ kind: "syntax", syntax: child });
    }
  }
  return {
    type: "heading",
    id: "",
    level: match[1]!.length as 1 | 2 | 3 | 4 | 5 | 6,
    children: normalizeInlinePieces(context, pieces, { depth, limit, quoteLinesEnd: false }),
    ...nodeLocation(context, { origin: { range: [line.start, line.end] } }),
  };
}

/**
 * 按 MediaWiki Poem 扩展的规则切分内部原文：
 * 去掉内容开头与结尾的一个换行，其余换行转成 `<br>`，
 * 但紧跟在仅含水平线标记的行之后，换行不转。
 */
function poemLines(context: NormalizeContext, inner: SyntaxRecord, limit: number): PoemLine[] {
  const { source } = context;
  let start = inner.range[0];
  let end = Math.min(inner.range[1], limit);
  if (source[start] === "\n") {
    start += 1;
  }
  if (end > start && source[end - 1] === "\n") {
    end -= 1;
  }
  return splitTextLines(source.slice(start, end), start).map((line) => ({
    start: line.start,
    end: line.start + line.text.length,
    br: line.hasNewline && !HR_ONLY_LINE.test(line.text),
  }));
}

/** 行首冒号缩进：把本行剩余内容包进 `mw-poem-indented` span。 */
function indentedSpan(
  context: NormalizeContext,
  level: number,
  children: WikitextNode[],
  line: PoemLine,
): WikitextNode {
  const attributes: WikitextAttribute[] = [
    { name: "class", value: INDENT_CLASS },
    { name: "style", value: `display: inline-block; margin-inline-start: ${level}em;` },
  ];
  return {
    type: "htmlElement",
    id: "",
    tag: "span",
    attributes,
    selfClosing: false,
    block: false,
    children,
    ...nodeLocation(context, { origin: { range: [line.start, line.end] } }),
  };
}

/**
 * Poem 内容先按 MediaWiki 的行规则恢复缩进与换行，再由内部语法节点构建行内和块级语义。
 * @param context 归一化上下文。
 * @param inner `ext-inner` 语法节点。
 * @param depth 当前块级深度。
 * @param limit 当前内容的源码上界。
 */
export function poemChildren(
  context: NormalizeContext,
  inner: SyntaxRecord,
  depth: number,
  limit: number,
): WikitextNode[] {
  const { source } = context;
  const children = tocChildren(context, inner);
  const lines = poemLines(context, inner, limit);
  const pieces: InlinePiece[] = [];
  let index = 0;
  let consumedUntil = inner.range[0];

  const appendBlock = (
    nodes: WikitextNode[],
    firstLine: number,
    start: number,
    end: number,
  ): void => {
    for (let i = firstLine; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.end > end) break;
      if (line.br && line.start >= start) addPoemBreak(source, nodes, line);
    }
    for (const node of nodes) pieces.push({ kind: "node", node });
  };

  for (const [lineIndex, line] of lines.entries()) {
    if (line.end <= consumedUntil) continue;
    while (index < children.length && children[index]!.range[1] <= line.start) index++;

    if (lineIndex === lines.length - 1 && !line.br) {
      // 诗末行才保留标题结构；更早的标题标记会随换行转成正文。
      const heading = headingLine(context, children, line, depth, limit);
      if (heading) {
        pieces.push({ kind: "node", node: heading });
        break;
      }
    }

    const markerIndex = listMarkerOnLine(children, line, index);
    const marker = markerIndex >= 0 ? children[markerIndex]! : undefined;
    const listPrefix = marker
      ? source
          .slice(line.start, marker.range[0])
          .replace(/<!--[\s\S]*?-->/gu, "")
          .trim()
      : "";
    if (marker && listPrefix === "" && !LINE_INDENT.test(source.slice(line.start, line.end))) {
      let lastLine = lineIndex;
      let lastMarker = markerIndex;
      while (lastLine + 1 < lines.length) {
        const next = listMarkerOnLine(children, lines[lastLine + 1]!, lastMarker + 1);
        if (next < 0) break;
        lastLine++;
        lastMarker = next;
      }
      const finalLine = lines[lastLine]!;
      const blockLimit = finalLine.end + Number(finalLine.br);
      let endIndex = lastMarker + 1;
      while (endIndex < children.length && children[endIndex]!.range[0] < blockLimit) endIndex++;
      const block = context.buildBlocks(children.slice(index, endIndex), blockLimit, depth + 1, {
        lineStartOffset: line.start,
      });
      appendBlock(block, lineIndex, line.start, finalLine.end);
      index = endIndex - 1;
      consumedUntil = blockLimit;
      continue;
    }

    const lineStart = Math.max(line.start, consumedUntil);
    const indent =
      lineStart === line.start ? LINE_INDENT.exec(source.slice(line.start, line.end)) : null;
    const indentLevel = indent?.[1]?.length ?? 0;
    const spaces = indent?.[2]?.length ?? 0;
    let contentStart = lineStart;
    if (indentLevel > 0) {
      contentStart = line.start + indentLevel;
    } else if (spaces > 0) {
      pieces.push({ kind: "generated", text: "\u00a0".repeat(spaces) });
      contentStart = line.start + spaces;
    }

    const linePieces: InlinePiece[] = [];
    while (index < children.length) {
      const child = children[index]!;
      if (child.range[0] >= line.end) {
        break;
      }
      if (child.type === "table" || child.type === "heading" || isBlockHtmlStart(child)) {
        pieces.push(...linePieces);
        linePieces.length = 0;
        if (child.type === "html") {
          const block = normalizeHtmlBlock(context, children, index, depth, limit);
          appendBlock([block.node], lineIndex, child.range[0], block.endOffset);
          consumedUntil = Math.max(consumedUntil, block.endOffset);
          while (index < children.length && children[index]!.range[0] < block.endOffset) index++;
        } else {
          const end = Math.min(child.range[1], limit);
          const block = context.buildBlocks([child], end, depth + 1);
          if (child.type === "table") appendBlock(block, lineIndex, child.range[0], end);
          else for (const node of block) pieces.push({ kind: "node", node });
          consumedUntil = Math.max(consumedUntil, end);
          index++;
        }
        continue;
      }
      if (child.type === "text") {
        const from = Math.max(contentStart, child.range[0]);
        const to = Math.min(line.end, child.range[1]);
        if (to > from) {
          linePieces.push({
            kind: "syntax",
            syntax: child,
            text: source.slice(from, to),
            start: from,
          });
        }
        if (child.range[1] > line.end) {
          // 跨行节点：下一行继续输出它的剩余部分。
          break;
        }
        index++;
        continue;
      }
      if (child.range[0] < contentStart || SYNTAX_ONLY_TYPES.has(child.type)) {
        // 行首变换已消费的标记或纯语法标记不进入正文。
        index++;
        continue;
      }
      if (child.type === "hr") {
        linePieces.push({
          kind: "node",
          node: { type: "thematicBreak", id: "", ...nodeLocation(context, { syntax: child }) },
        });
        index++;
        continue;
      }
      linePieces.push({ kind: "syntax", syntax: child });
      index++;
    }

    if (indentLevel > 0) {
      // 缩进 span 直接包裹冒号之后的原文，不裁剪其中的空白。
      const content = normalizeInlinePieces(context, linePieces, {
        depth,
        limit,
        quoteLinesEnd: false,
      });
      pieces.push({ kind: "node", node: indentedSpan(context, indentLevel, content, line) });
    } else {
      pieces.push(...linePieces);
    }
    if (line.br && line.end > consumedUntil) {
      // MediaWiki 把换行替换成 `<br />` 加一个换行符，换行符留在内容里。
      pieces.push({ kind: "node", node: { type: "lineBreak", id: "" } });
      pieces.push({ kind: "generated", text: "\n" });
    }
  }

  return normalizeInlinePieces(context, trimInlinePieces(context, pieces), {
    depth,
    limit,
    quoteLinesEndAfterBreak: true,
  });
}
