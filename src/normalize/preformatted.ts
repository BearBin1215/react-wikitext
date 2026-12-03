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

/** 注释在源码中的区间；预处理器会先删除注释，再按行判断缩进预格式化。 */
interface CommentRange {
  readonly start: number;
  readonly end: number;
}

/** 收集当前容器直接子节点中的注释区间。 */
export function commentRanges(nodes: readonly WikitextSyntaxNode[]): CommentRange[] {
  const ranges: CommentRange[] = [];
  for (const node of nodes) {
    if (node.type === "comment") {
      ranges.push({ start: node.range[0], end: node.range[1] });
    }
  }
  return ranges;
}

/** 删除行内注释后的一段文本；`start` 是该段在源码中的起点。 */
export interface MaskedLineSegment {
  readonly text: string;
  readonly start: number;
}

/** 删除行内完整注释后的行；`segments` 保留原文偏移，`text` 是各段拼接后的文本。 */
interface MaskedLine {
  readonly text: string;
  readonly hasComment: boolean;
  readonly segments: readonly MaskedLineSegment[];
}

/**
 * 删除该行内的注释；跨行注释无法在不改变行结构的前提下还原，返回 null。
 * `hasComment` 表示该行确实包含注释，供注释独占行判定使用。
 */
export function maskLineComments(
  source: string,
  lineStart: number,
  lineEnd: number,
  comments: readonly CommentRange[],
): MaskedLine | null {
  if (comments.length === 0) {
    return {
      text: source.slice(lineStart, lineEnd),
      hasComment: false,
      segments: [{ text: source.slice(lineStart, lineEnd), start: lineStart }],
    };
  }
  let low = 0;
  let high = comments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (comments[middle]!.end <= lineStart) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const segments: MaskedLineSegment[] = [];
  let cursor = lineStart;
  let hasComment = false;
  for (let index = low; index < comments.length; index++) {
    const comment = comments[index]!;
    if (comment.start >= lineEnd) {
      break;
    }
    if (comment.start < lineStart || comment.end > lineEnd) {
      return null;
    }
    hasComment = true;
    if (comment.start > cursor) {
      segments.push({ text: source.slice(cursor, comment.start), start: cursor });
    }
    cursor = comment.end;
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
 * 对应 MediaWiki：行首为单个空格、注释删除后仍有内容（或已处于 `<pre>` 中），
 * 行内没有块级 HTML 标签，且首个非空白内容不是表格起始。`preOpen` 为真时，
 * 只含空格的行会延续同一个 `<pre>`。
 */
export function analyzePreformattedLine(
  context: NormalizeContext,
  comments: readonly CommentRange[],
  lineStart: number,
  lineEnd: number,
  preOpen: boolean,
): LinePreAnalysis {
  const masked = maskLineComments(context.source, lineStart, lineEnd, comments);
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

/** 该物理行是否按行首空格进入预格式化。 */
function isPreformattedLine(
  context: NormalizeContext,
  comments: readonly CommentRange[],
  lineStart: number,
  lineEnd: number,
  preOpen: boolean,
): boolean {
  return analyzePreformattedLine(context, comments, lineStart, lineEnd, preOpen).pre;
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
  const comments = commentRanges(nodes);
  const { positions } = context;
  const firstLine = positions.lineAt(first.range[0]);
  for (let line = firstLine; line < positions.lineCount; line++) {
    const [lineStart, lineEnd] = positions.lineRange(line);
    if (lineStart > end) {
      break;
    }
    if (isPreformattedLine(context, comments, lineStart, lineEnd, false)) {
      return true;
    }
  }
  return false;
}
