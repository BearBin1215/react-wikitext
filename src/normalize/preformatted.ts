import type { WikitextSyntaxNode } from "../ast/model";
import { isBlankAscii } from "../shared/whitespace";
import type { NormalizeContext } from "./context";
import { BLOCK_TAG_SOURCE } from "./html";
import { categoryRemovedRanges, firstRangeEndingAfter, type RemovedRange } from "./removed";

/**
 * MediaWiki `BlockLevelPass` 中会压制缩进预格式化的 HTML 标签：
 * 块级标签加上 `hr`。这些标签在行内出现时，即使行首是空格也不进入 `<pre>`；
 * `aside`/`figure` 等不被解析为块级标签的未知标签不在此列。
 */
const BLOCK_TAG_ON_LINE = new RegExp(`</?(?:${BLOCK_TAG_SOURCE}|hr)\\b`, "iu");

/** 行的首个非空白内容为表格起始；MediaWiki 在预格式化判定前先处理表格。 */
const TABLE_START = /^[ \t]*\{\|/u;

/** 预处理器移除的源码区间；只有注释独占行会连同换行吞并。 */
interface InvisibleRange {
  readonly start: number;
  readonly end: number;
  readonly comment: boolean;
  /** 允许跨行裁剪；分类剥离区间需要，注释与 include 标签保持原有行为。 */
  readonly clip?: boolean;
}

/**
 * 收集当前容器中不产生输出的源码区间：注释、includeonly 内容、noinclude/onlyinclude 标签，
 * 以及调用方给出的分类剥离区间。分类区间允许跨行裁剪，其余区间保持原有行为。
 */
export function invisibleRanges(
  nodes: readonly WikitextSyntaxNode[],
  removed: readonly RemovedRange[] = [],
): InvisibleRange[] {
  const ranges: InvisibleRange[] = removed.map(({ start, end }) => ({
    start,
    end,
    comment: false,
    clip: true,
  }));
  for (const node of nodes) {
    if (node.type === "comment" || node.type === "include" || node.type === "noinclude") {
      ranges.push({
        start: node.range[0],
        end: node.range[1],
        comment: node.type === "comment",
      });
    }
  }
  // 节点区间已按起点排序，只有并入分类区间时才需要重新排序。
  if (removed.length > 0) {
    ranges.sort((left, right) => left.start - right.start);
  }
  return ranges;
}

/** 删除行内不可见节点后的一段文本；`start` 是该段在源码中的起点。 */
export interface MaskedLineSegment {
  readonly text: string;
  readonly start: number;
}

/** 删除行内不可见节点后的行；`segments` 保留原文偏移，`text` 是各段拼接后的文本。 */
export interface MaskedLine {
  readonly text: string;
  readonly hasComment: boolean;
  readonly segments: readonly MaskedLineSegment[];
}

/**
 * 删除该行内的不可见节点；跨行节点无法在不改变行结构的前提下还原，返回 null。
 * `hasComment` 表示该行确实包含注释，供注释独占行判定使用。
 */
export function maskInvisibleLine(
  source: string,
  lineStart: number,
  lineEnd: number,
  ranges: readonly InvisibleRange[],
): MaskedLine | null {
  if (ranges.length === 0) {
    return {
      text: source.slice(lineStart, lineEnd),
      hasComment: false,
      segments: [{ text: source.slice(lineStart, lineEnd), start: lineStart }],
    };
  }
  const segments: MaskedLineSegment[] = [];
  let cursor = lineStart;
  let hasComment = false;
  for (let index = firstRangeEndingAfter(ranges, lineStart); index < ranges.length; index++) {
    const range = ranges[index]!;
    if (range.start >= lineEnd) {
      break;
    }
    const clipped = range.start < lineStart || range.end > lineEnd;
    if (clipped && range.clip !== true) {
      return null;
    }
    const start = Math.max(range.start, lineStart);
    const end = Math.min(range.end, lineEnd);
    hasComment ||= range.comment;
    if (start > cursor) {
      segments.push({ text: source.slice(cursor, start), start: cursor });
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < lineEnd) {
    segments.push({ text: source.slice(cursor, lineEnd), start: cursor });
  }
  return {
    text: segments.map((segment) => segment.text).join(""),
    hasComment,
    segments,
  };
}

/** 单行的缩进预格式化判定结果。 */
interface LinePreAnalysis {
  /** 该行按行首空格进入或延续 `<pre>`。 */
  readonly pre: boolean;
  /** 整行只有注释与空白；预处理器会连同换行吞并，不结束已打开的 `<pre>`。 */
  readonly commentOnly: boolean;
}

/**
 * 判定物理行的缩进预格式化状态。
 *
 * 对应 MediaWiki：去掉行内注释与 include 标签后，行首为空格且仍有内容（或已处于 `<pre>` 中），
 * 行内没有块级 HTML 标签，且首个非空白内容不是表格起始。`preOpen` 为真时，
 * 只含空格的行会延续同一个 `<pre>`。
 */
export function analyzePreformattedLine(
  context: NormalizeContext,
  ranges: readonly InvisibleRange[],
  lineStart: number,
  lineEnd: number,
  preOpen: boolean,
): LinePreAnalysis {
  const masked = maskInvisibleLine(context.source, lineStart, lineEnd, ranges);
  if (masked === null) {
    return { pre: false, commentOnly: false };
  }
  const commentOnly = masked.hasComment && isBlankAscii(masked.text);
  if (commentOnly) {
    return { pre: preOpen, commentOnly: true };
  }
  if (
    !masked.text.startsWith(" ") ||
    BLOCK_TAG_ON_LINE.test(masked.text) ||
    TABLE_START.test(masked.text)
  ) {
    return { pre: false, commentOnly: false };
  }
  return { pre: preOpen || !isBlankAscii(masked.text), commentOnly: false };
}

/** HTML 容器中允许使用缩进预格式化的标签。 */
export function allowsIndentPre(tag: string): boolean {
  return tag === "div" || tag === "center";
}

/** 检查容器内容是否包含缩进预格式化行。 */
export function hasPreformattedLine(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  limit: number,
): boolean {
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!first || !last) {
    return false;
  }
  const end = Math.min(last.range[1], limit);
  const invisible = invisibleRanges(nodes, categoryRemovedRanges(context.source, nodes));
  const { positions } = context;
  const firstLine = positions.lineAt(first.range[0]);
  for (let line = firstLine; line < positions.lineCount; line++) {
    const [lineStart, lineEnd] = positions.lineRange(line);
    if (lineStart > end) {
      break;
    }
    if (analyzePreformattedLine(context, invisible, lineStart, lineEnd, false).pre) {
      return true;
    }
  }
  return false;
}
