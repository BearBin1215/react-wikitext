import type { SyntaxRecord } from "../../syntax/model";
import { RAW_TEXT_BLOCK_TAGS } from "../../core/html";
import { classifyHtmlTag, htmlTagName, isClosingHtml, isSelfClosingHtml } from "./html";
import { isBlockLevelNode } from "./block-policy";

interface HtmlBoundary {
  readonly index: number;
  readonly kind: "explicit" | "implicit" | "unclosed";
}

/** 子容器会切分同一组语法节点。记录相对距离，使切分后的下标仍然有效。 */
export type HtmlBoundaries = Map<SyntaxRecord, { distance: number; kind: HtmlBoundary["kind"] }>;

interface OpenElement {
  readonly index: number;
  readonly tag: string;
  readonly previous: number;
  readonly opaque: boolean;
}

/** 在当前作用域中找最近的同类元素，内层表格、列表和定义列表各自隔开。 */
function impliedEnd(open: ReadonlyMap<string, number>, next: string): number {
  if (
    next !== "li" &&
    next !== "dt" &&
    next !== "dd" &&
    next !== "tr" &&
    next !== "td" &&
    next !== "th"
  )
    return -1;
  const table = Math.max(open.get("table") ?? -1, open.get("caption") ?? -1);
  const cell = Math.max(open.get("td") ?? -1, open.get("th") ?? -1);
  if (next === "tr") {
    const row = Math.max(open.get("tr") ?? -1, cell);
    return row > table ? row : -1;
  }
  if (next === "td" || next === "th") {
    return cell > Math.max(table, open.get("tr") ?? -1) ? cell : -1;
  }
  if (next === "li") {
    const item = open.get("li") ?? -1;
    return item > Math.max(table, cell, open.get("ul") ?? -1, open.get("ol") ?? -1) ? item : -1;
  }
  const definition = Math.max(open.get("dt") ?? -1, open.get("dd") ?? -1);
  return definition > Math.max(table, cell, open.get("dl") ?? -1) ? definition : -1;
}

function paragraphEnd(open: ReadonlyMap<string, number>): number {
  const paragraph = open.get("p");
  if (paragraph === undefined) return -1;
  const scope = Math.max(
    open.get("table") ?? -1,
    open.get("caption") ?? -1,
    open.get("td") ?? -1,
    open.get("th") ?? -1,
  );
  return paragraph > scope ? paragraph : -1;
}

/** 当前列表行或父容器可能在已配对的结束标签之前截断内容。 */
function clippedBoundary(
  nodes: readonly SyntaxRecord[],
  index: number,
  limit: number,
  known: number,
): number {
  let low = index + 1;
  let high = Math.min(known, nodes.length);
  if (low === high || nodes[high - 1]!.range[0] < limit) return high;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (nodes[middle]!.range[0] < limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * 一次扫描记录外层及内层标签的边界。按标签维护栈顶位置，退栈时恢复同名祖先，
 * 显式结束标签和可省略的结束标签都无需逐层倒查。
 */
export function findHtmlBoundary(
  boundaries: HtmlBoundaries,
  nodes: readonly SyntaxRecord[],
  index: number,
  limit: number,
): HtmlBoundary {
  const first = nodes[index]!;
  const known = boundaries.get(first);
  if (known) {
    const end = index + known.distance;
    if (end >= nodes.length || nodes[end]!.range[0] >= limit) {
      return { index: clippedBoundary(nodes, index, limit, end), kind: "unclosed" };
    }
    // 错配的祖先闭合标签可能只在外层生效，子容器继续向后查找自己的边界。
    if (known.kind !== "unclosed") return { index: end, kind: known.kind };
  }
  const stack: OpenElement[] = [];
  const open = new Map<string, number>();
  const push = (start: number, tag: string, kind = classifyHtmlTag(tag)): void => {
    const previous = open.get(tag) ?? -1;
    open.set(tag, stack.length);
    stack.push({
      index: start,
      tag,
      previous,
      opaque: kind === "banned" || RAW_TEXT_BLOCK_TAGS.has(tag),
    });
  };
  const close = (match: number, end: number, kind: HtmlBoundary["kind"]): void => {
    while (stack.length > match) {
      const element = stack.pop()!;
      if (element.previous < 0) open.delete(element.tag);
      else open.set(element.tag, element.previous);
      boundaries.set(nodes[element.index]!, {
        distance: end - element.index,
        kind: stack.length === match ? kind : "unclosed",
      });
    }
  };
  push(index, htmlTagName(first));
  let cursor = index + 1;
  for (; cursor < nodes.length; cursor++) {
    const candidate = nodes[cursor]!;
    if (candidate.range[0] >= limit) break;
    if (candidate.type === "text") continue;
    const tag = htmlTagName(candidate);
    const current = stack[stack.length - 1]!;
    // 禁止标签与原文容器内不应用隐式闭合，防止内容提前逃出受控容器。
    if (current.opaque && (candidate.type !== "html" || tag !== current.tag)) continue;
    if (candidate.type === "html" && isClosingHtml(candidate)) {
      const match = open.get(tag);
      if (match !== undefined) close(match, cursor, "explicit");
      if (match === 0) return { index: cursor, kind: "explicit" };
      continue;
    }
    // pre 等扩展与 wiki 块结构也会结束段落；引用列表留给准备阶段按实际内容分段。
    const kind = candidate.type === "html" ? classifyHtmlTag(tag) : undefined;
    const closesParagraph =
      candidate.type === "html"
        ? kind === "block" || tag === "hr"
        : tag !== "references" && isBlockLevelNode(candidate);
    if (!current.opaque && closesParagraph) {
      const paragraph = paragraphEnd(open);
      if (paragraph >= 0) close(paragraph, cursor, "implicit");
      if (paragraph === 0) return { index: cursor, kind: "implicit" };
    }
    if (candidate.type !== "html") continue;
    if (!current.opaque && kind === "block") {
      // 行开标签同时结束当前单元格与行，因此需要依次关闭作用域内的元素。
      for (let match = impliedEnd(open, tag); match >= 0; match = impliedEnd(open, tag)) {
        close(match, cursor, "implicit");
        if (match === 0) return { index: cursor, kind: "implicit" };
      }
    }
    if (kind !== "void" && kind !== "drop" && !isSelfClosingHtml(candidate))
      push(cursor, tag, kind);
  }
  close(0, cursor, "unclosed");
  return { index: cursor, kind: "unclosed" };
}
