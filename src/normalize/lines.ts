import type { WikitextRange, WikitextSyntaxNode } from "../ast/model";
import { isBlankAscii } from "../shared/whitespace";
import type { NormalizeContext } from "./context";
import { htmlTagName } from "./html";
import {
  categoryRemovedRanges,
  firstRangeEndingAfter,
  mergeRanges,
  visibleSpans,
  type RemovedRange,
} from "./removed";

/** 外层有效行的源码边界和去掉不可见标记后的文本。列表正文起点仍使用原文偏移。 */
export interface EffectiveLine {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** 本行起始的表格，包含完整的跨行语法区间。 */
  readonly table?: WikitextSyntaxNode;
  readonly listPrefix?: string;
  readonly contentStart: number;
  readonly commentOnly: boolean;
  /** 可能是列表标记本身，也可能是使上游将标记解析为普通文本的引用区或分类。 */
  readonly listStart?: WikitextSyntaxNode;
  /** 仅有引用区和空白时，同行的引用区共用一个空行位置。 */
  readonly lastReference?: number;
}

export interface EffectiveLines {
  readonly removed: readonly RemovedRange[];
  readonly at: (offset: number) => EffectiveLine;
}

/** 片段边界对应后一片段的起点，所有片段结束后对应行尾。 */
function sourceOffset(spans: readonly WikitextRange[], index: number, endOffset: number): number {
  for (const [start, end] of spans) {
    if (index < end - start) return start + index;
    index -= end - start;
  }
  return endOffset;
}

const LIST_PREFIX = /^[*#;:]+[ \t]*/u;

export function isReferencesExtension(node: WikitextSyntaxNode): boolean {
  return node.type === "ext" && htmlTagName(node) === "references";
}

/** 当前容器只认外层换行。行内节点内部的换行仍留给其子树，分类剥离的换行则完全消失。 */
export function effectiveLines(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  limit: number,
  lineStartOffset?: number,
): EffectiveLines {
  const { positions, source } = context;
  const removed = categoryRemovedRanges(source, nodes);
  const hidden = [...removed];
  let tables: Map<number, WikitextSyntaxNode> | undefined;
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
      (node.type === "double-underscore" && node !== context.explicitToc)
    ) {
      hidden.push({ start, end });
    }
    // 表格内部的换行由表格自己处理。外层只需定位起始行，以区分缩进表格和普通列表项。
    if (node.type === "table") {
      (tables ??= new Map()).set(node.position.start.line - 1, node);
      continue;
    }
    if (
      node.type !== "text" &&
      node.type !== "heading" &&
      node.position.start.line !== node.position.end.line
    ) {
      join(start, end);
    }
  }
  const invisible = mergeRanges(hidden);
  const runs = mergeRanges(joined, false);
  let last: EffectiveLine | undefined;
  const at = (offset: number): EffectiveLine => {
    if (last && last.start <= offset && offset <= last.end) return last;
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
    const end = Math.min(positions.lineRange(lastLine)[1], limit);
    const spans = visibleSpans(start, end, invisible);
    const text = spans.map(([from, to]) => source.slice(from, to)).join("");
    const table = tables?.get(lastLine);
    // 表格在预格式化之前识别，允许缩进冒号前有空白。普通列表仍要求标记位于行首。
    const listPrefix = table ? /^[ \t]*(:+)/u.exec(text)?.[1] : LIST_PREFIX.exec(text)?.[0];
    let contentStart = start;
    let listStart: WikitextSyntaxNode | undefined;
    let lastReference: number | undefined;
    let commentOnly = false;
    if (listPrefix) {
      // 上游通常保留 list/dd。引用区或分类在前时，标记可能仍在普通文本中。
      contentStart = table?.range[0] ?? sourceOffset(spans, listPrefix.length, end);
      const marker = table ? sourceOffset(spans, text.indexOf(":"), end) : spans[0]![0];
      for (let i = firstRangeEndingAfter(nodes, start); i < nodes.length; i++) {
        const node = nodes[i]!;
        if (node.range[0] > marker) break;
        if (isReferencesExtension(node) || node.type === "list" || node.type === "dd") {
          listStart = node;
          break;
        }
        if (node.type === "category") listStart ??= node;
      }
    } else if (isBlankAscii(text)) {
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
    last = {
      start,
      end,
      text,
      table,
      listPrefix,
      contentStart,
      listStart,
      commentOnly,
      lastReference,
    };
    return last;
  };
  return { removed, at };
}
