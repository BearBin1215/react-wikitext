import type { WikitextRange } from "../../core/source/types";
import type { SyntaxRecord } from "../../syntax/model";
import { asciiTrimStartIndex } from "../../core/whitespace";
import type { NormalizeContext } from "./context";
import { htmlTagName } from "./html";
import {
  categoryRemovedRanges,
  firstRangeEndingAfter,
  mergeRanges,
  visibleSpans,
  type RemovedRange,
} from "./removed";

/** 外层有效行的源码边界和去掉不可见标记后的行首信息。列表正文起点仍使用原文偏移。 */
export interface EffectiveLine {
  readonly start: number;
  readonly end: number;
  /** 首个非 ASCII 空白字符的源码位置，整行空白时等于行尾。 */
  readonly firstContent: number;
  readonly leadingSpace: boolean;
  /** 仅含空格和制表符。 */
  readonly blank: boolean;
  /** 本行起始的表格，包含完整的跨行语法区间。 */
  readonly table?: SyntaxRecord;
  readonly listPrefix?: string;
  readonly contentStart: number;
  readonly commentOnly: boolean;
  /** 可能是列表标记本身，也可能是使扫描器将标记保留为普通文本的引用区或分类。 */
  readonly listStart?: SyntaxRecord;
  /** 仅有引用区和空白时，同行的引用区共用一个空行位置。 */
  readonly lastReference?: number;
}

export interface EffectiveLines {
  readonly removed: readonly RemovedRange[];
  readonly startAt: (offset: number) => number;
  readonly at: (offset: number, limit?: number) => EffectiveLine;
}

/** 片段边界对应后一片段的起点，所有片段结束后对应行尾。 */
function sourceOffset(
  spans: readonly WikitextRange[] | undefined,
  index: number,
  startOffset: number,
  endOffset: number,
): number {
  if (!spans) return startOffset + index;
  for (const [start, end] of spans) {
    if (index < end - start) return start + index;
    index -= end - start;
  }
  return endOffset;
}

const LIST_PREFIX = /^[*#;:]+[ \t]*/u;

export function isReferencesExtension(node: SyntaxRecord): boolean {
  return node.type === "ext" && htmlTagName(node) === "references";
}

/** 当前容器只认外层换行。行内节点内部的换行仍留给其子树，分类剥离的换行则完全消失。 */
export function effectiveLines(
  context: NormalizeContext,
  nodes: readonly SyntaxRecord[],
  limit: number,
  lineStartOffset?: number,
): EffectiveLines {
  const { positions, source } = context;
  const removed = categoryRemovedRanges(source, nodes);
  const hidden = [...removed];
  let tables: Map<number, SyntaxRecord> | undefined;
  const joined: RemovedRange[] = [];
  const join = (start: number, end: number): void => {
    const first = positions.lineAt(start);
    const last = positions.lineAt(end);
    if (first !== last) joined.push({ start: first, end: last + 1 });
  };
  for (const { start, end } of removed) join(start, end);
  for (const node of nodes) {
    const [start, end] = node.range;
    if (
      node.type === "comment" ||
      node.type === "include" ||
      node.type === "noinclude" ||
      isReferencesExtension(node) ||
      (node.type === "double-underscore" && !context.explicitTocs.has(node))
    ) {
      hidden.push({ start, end });
    }
    // 表格内部的换行由表格自己处理。外层只需定位起始行，以区分缩进表格和普通列表项。
    if (node.type === "table") {
      (tables ??= new Map()).set(positions.lineAt(start), node);
      continue;
    }
    if (node.type !== "text" && node.type !== "heading") join(start, end);
  }
  const invisible = mergeRanges(hidden);
  const runs = mergeRanges(joined, false);
  const bounds = (offset: number) => {
    const index = positions.lineAt(offset);
    const run = runs[firstRangeEndingAfter(runs, index)];
    const inRun = run && run.start <= index;
    const firstLine = inRun ? run.start : index;
    const naturalStart = positions.lineRange(firstLine)[0];
    const start =
      lineStartOffset !== undefined && positions.lineAt(lineStartOffset) === firstLine
        ? Math.max(naturalStart, lineStartOffset)
        : naturalStart;
    const lastLine = inRun ? run.end - 1 : index;
    return { start, lastLine };
  };
  const startAt = (offset: number) => bounds(offset).start;
  const read = (offset: number, cap: number): EffectiveLine => {
    const { start, lastLine } = bounds(offset);
    const end = Math.min(positions.lineRange(lastLine)[1], cap);
    const spans = invisible.length ? visibleSpans(start, end, invisible) : undefined;
    const text = spans
      ? spans.map(([from, to]) => source.slice(from, to)).join("")
      : source.slice(start, end);
    const visible = asciiTrimStartIndex(text);
    const table = tables?.get(lastLine);
    // 表格在预格式化之前识别，允许缩进冒号前有空白。普通列表仍要求标记位于行首。
    const listPrefix = table ? /^[ \t]*(:+)/u.exec(text)?.[1] : LIST_PREFIX.exec(text)?.[0];
    let contentStart = start;
    let listStart: SyntaxRecord | undefined;
    let lastReference: number | undefined;
    let commentOnly = false;
    if (listPrefix) {
      // 扫描器通常保留 list/dd。引用区或分类在前时，标记可能仍在普通文本中。
      contentStart = table?.range[0] ?? sourceOffset(spans, listPrefix.length, start, end);
      const marker = sourceOffset(spans, table ? text.indexOf(":") : 0, start, end);
      for (let i = firstRangeEndingAfter(nodes, start); i < nodes.length; i++) {
        const node = nodes[i]!;
        if (node.range[0] > marker) break;
        if (isReferencesExtension(node) || node.type === "list" || node.type === "dd") {
          listStart = node;
          break;
        }
        if (node.type === "category") listStart ??= node;
      }
    } else if (visible === text.length) {
      let hasSwitch = false;
      for (let i = firstRangeEndingAfter(nodes, start); i < nodes.length; i++) {
        const node = nodes[i]!;
        if (node.range[0] >= end) break;
        if (isReferencesExtension(node)) lastReference = i;
        hasSwitch ||= node.type === "double-underscore";
        commentOnly ||= node.type === "comment";
      }
      commentOnly &&= !hasSwitch && lastReference === undefined;
    }
    return {
      start,
      end,
      firstContent: sourceOffset(spans, visible, start, end),
      // 标题后续接的链接已占据行首，标签内的空格不能触发缩进预格式化。
      leadingSpace:
        text.startsWith(" ") &&
        nodes[firstRangeEndingAfter(nodes, start)]?.type !== "link-continuation",
      blank: visible === text.length && /^[ \t]*$/u.test(text),
      table,
      listPrefix,
      contentStart,
      listStart,
      commentOnly,
      lastReference,
    };
  };
  let last: EffectiveLine | undefined;
  let clipped: EffectiveLine | undefined;
  const at = (offset: number, cap = limit): EffectiveLine => {
    if (!last || offset < last.start || offset > last.end) {
      last = read(offset, limit);
      clipped = undefined;
    }
    if (last.end <= cap) return last;
    if (clipped?.end === cap) return clipped;
    // 只有截断后变成空白行时，注释和引用区的行语义才会改变。
    clipped = last.firstContent >= cap ? read(offset, cap) : { ...last, end: cap };
    return clipped;
  };
  return { removed, at, startAt };
}
