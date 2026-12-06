import type { WikitextSyntaxNode } from "../ast/model";
import type { NormalizeContext } from "./context";
import { BLOCK_TAG_SOURCE } from "./html";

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
}

/** 收集当前容器中的注释、includeonly 内容与 noinclude/onlyinclude 标签区间。 */
export function invisibleRanges(nodes: readonly WikitextSyntaxNode[]): InvisibleRange[] {
  const ranges: InvisibleRange[] = [];
  for (const node of nodes) {
    if (node.type === "comment" || node.type === "include" || node.type === "noinclude") {
      ranges.push({
        start: node.range[0],
        end: node.range[1],
        comment: node.type === "comment",
      });
    }
  }
  return ranges;
}

/** 删除行内不可见节点后的一段文本；`start` 是该段在源码中的起点。 */
export interface MaskedLineSegment {
  readonly text: string;
  readonly start: number;
}

/** 删除行内不可见节点后的行；`segments` 保留原文偏移，`text` 是各段拼接后的文本。 */
interface MaskedLine {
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
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle]!.end <= lineStart) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const segments: MaskedLineSegment[] = [];
  let cursor = lineStart;
  let hasComment = false;
  for (let index = low; index < ranges.length; index++) {
    const range = ranges[index]!;
    if (range.start >= lineEnd) {
      break;
    }
    if (range.start < lineStart || range.end > lineEnd) {
      return null;
    }
    hasComment ||= range.comment;
    if (range.start > cursor) {
      segments.push({ text: source.slice(cursor, range.start), start: cursor });
    }
    cursor = range.end;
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
  const commentOnly = masked.hasComment && masked.text.trim() === "";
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
  return { pre: preOpen || masked.text.trim() !== "", commentOnly: false };
}

/**
 * 块级 HTML 容器是否允许缩进预格式化。
 *
 * MediaWiki 在 `div`、`center` 等标签行上只关闭段落、不进入块模式，后续
 * 空格行仍可生成 `<pre>`；`ul`、`ol`、`dl`、`table`、`li` 等标签行会进入块模式，
 * 在闭合标签出现前压制缩进预格式化。
 */
export function allowsIndentPre(tag: string): boolean {
  return tag === "div" || tag === "center";
}

/** 内容区间内是否存在缩进预格式化行；`div`、`center` 据此决定是否按块级归一化。 */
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
  const invisible = invisibleRanges(nodes);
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
