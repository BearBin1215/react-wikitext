import type { WikitextNode, WikitextRange, WikitextSyntaxNode } from "../ast/model";
import { WikitextParseError } from "../ast/errors";
import type { NormalizeBlockBuilder, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import {
  classifyHtmlTag,
  htmlTagName,
  isBlockHtmlStart,
  isClosingHtml,
  isSelfClosingHtml,
  trackBannedTag,
} from "./html";
import { normalizeHtmlBlock } from "./html-block";
import {
  commentNode,
  hasMeaningfulPieces,
  normalizeInlinePieces,
  trimInlinePieces,
  type InlinePiece,
} from "./inline";
import {
  invisibleRanges,
  maskInvisibleLine,
  type MaskedLine,
  type MaskedLineSegment,
} from "./preformatted";
import { categoryRemovedRanges, isRemovedOffset, visibleSpans, type RemovedRange } from "./removed";
import { isBlankAscii } from "../shared/whitespace";

const LIST_PREFIX = /^([*#;:]+)[ \t]*/u;

/** 一个有效列表行；分类链接剥离换行时可能跨越多个物理行。 */
interface EffectiveLine extends MaskedLine {
  readonly start: number;
  readonly end: number;
}

interface ListLine {
  readonly end: number;
  readonly contentStart: number;
  readonly chars: string;
  /** 列表标记之前、与标记同行的注释。 */
  readonly leadingComments: readonly WikitextSyntaxNode[];
  /** 本行之后、下一列表行之前的注释。 */
  readonly trailingComments: WikitextSyntaxNode[];
}

type VirtualItemTag = "li" | "dt" | "dd";
type VirtualBlockTag = "ul" | "ol" | "dl";

interface VirtualItem {
  readonly tag: VirtualItemTag;
  /** 本行内容的源码区间；只有子列表的容器项没有区间，位置回退到整个列表。 */
  range?: { start: number; end: number };
  readonly children: VirtualBlock[];
  /** 放在项内容之前的注释。 */
  leadingComments?: WikitextNode[];
  /** 放在项内容之后的注释。 */
  trailingComments?: WikitextNode[];
}

interface VirtualBlock {
  readonly tag: VirtualBlockTag;
  readonly items: VirtualItem[];
}

interface ListResult {
  readonly nodes: WikitextNode[];
  readonly endOffset: number;
}

function listTag(char: string): VirtualBlockTag {
  if (char === "*") {
    return "ul";
  }
  if (char === "#") {
    return "ol";
  }
  return "dl";
}

/** 语法节点按 range 有序；返回第一个 end 超过 offset 的下标。 */
function lowerBound(nodes: readonly WikitextSyntaxNode[], offset: number): number {
  let low = 0;
  let high = nodes.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (nodes[middle]!.range[1] <= offset) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/** 完整位于一行内的注释节点；跨行注释不返回，调用方按普通行处理。 */
function commentsInLine(
  nodes: readonly WikitextSyntaxNode[],
  lineStart: number,
  lineEnd: number,
): WikitextSyntaxNode[] {
  const result: WikitextSyntaxNode[] = [];
  for (let index = lowerBound(nodes, lineStart); index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.range[0] >= lineEnd) {
      break;
    }
    if (node.type === "comment" && node.range[0] >= lineStart && node.range[1] <= lineEnd) {
      result.push(node);
    }
  }
  return result;
}

/**
 * 把删除注释后文本中的下标映射回源码偏移。
 * 位于片段边界上时取后一片段的起点；达到各段累计长度时返回行尾。
 */
function sourceOffsetOf(
  segments: readonly MaskedLineSegment[],
  index: number,
  lineEnd: number,
): number {
  let remaining = index;
  for (const segment of segments) {
    if (remaining < segment.text.length) {
      return segment.start + remaining;
    }
    remaining -= segment.text.length;
  }
  return lineEnd;
}

function findDefinitionSeparator(
  nodes: readonly WikitextSyntaxNode[],
  start: number,
  end: number,
): WikitextSyntaxNode | undefined {
  for (let index = lowerBound(nodes, start); index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.range[0] >= end) {
      break;
    }
    if (node.type === "dd") {
      return node;
    }
  }
  return undefined;
}

type ContentSegment =
  | { readonly pieces: readonly InlinePiece[] }
  | { readonly block: WikitextNode };

/**
 * 把一行列表内容切成行内片段与“同行完整闭合的块级 HTML”。
 * `startIndex` 由调用方用二分定位传入，避免每个列表项都从节点数组头部重新扫描。
 */
function lineSegments(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  startIndex: number,
  range: { readonly start: number; readonly end: number },
  depth: number,
  buildBlocks: NormalizeBlockBuilder,
  banned: string[],
  removed: readonly RemovedRange[],
): ContentSegment[] {
  const segments: ContentSegment[] = [];
  let pieces: InlinePiece[] = [];
  let consumed = range.start;
  const flush = (): void => {
    if (pieces.length > 0) {
      segments.push({ pieces });
      pieces = [];
    }
  };
  const pushText = (node: WikitextSyntaxNode, from: number, to: number): void => {
    for (const [start, end] of visibleSpans(from, to, removed)) {
      pieces.push({
        kind: "syntax",
        syntax: node,
        text: context.source.slice(start, end),
        start,
      });
    }
  };

  for (let index = startIndex; index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.range[0] >= range.end) {
      break;
    }
    if (node.range[1] <= consumed) {
      continue;
    }
    if (node.type === "list" || node.type === "dd") {
      // 标记 token 自带尾随空白；前缀正则只消费 ASCII 空白，
      // 其余（如 U+3000）仍属于列表项内容，不能随标记一起丢弃。
      const from = Math.max(range.start, node.range[0], consumed);
      const to = Math.min(range.end, node.range[1]);
      if (to > from) {
        pushText(node, from, to);
      }
      continue;
    }
    if (node.type === "html") {
      const tag = htmlTagName(node);
      if (classifyHtmlTag(tag) === "banned") {
        trackBannedTag(banned, tag, isClosingHtml(node), isSelfClosingHtml(node));
      }
    }
    if (banned.length === 0 && node.range[0] >= consumed && isBlockHtmlStart(node)) {
      const result = normalizeHtmlBlock(context, nodes, index, depth, buildBlocks, range.end);
      if (result.closed && result.endOffset <= range.end) {
        flush();
        segments.push({ block: result.node });
        consumed = result.endOffset;
        continue;
      }
    }
    if (node.type === "text") {
      const from = Math.max(range.start, node.range[0], consumed);
      const to = Math.min(range.end, node.range[1]);
      if (to > from) {
        pushText(node, from, to);
      }
      continue;
    }
    if (node.range[0] >= consumed) {
      pieces.push({ kind: "syntax", syntax: node });
    }
  }

  flush();
  return segments;
}

function itemContent(
  context: NormalizeContext,
  item: VirtualItem,
  nodes: readonly WikitextSyntaxNode[],
  syntax: WikitextSyntaxNode,
  depth: number,
  buildBlocks: NormalizeBlockBuilder,
  removed: readonly RemovedRange[],
): WikitextNode[] {
  const children: WikitextNode[] = [...(item.leadingComments ?? [])];
  const banned: string[] = [];
  let pieces: InlinePiece[] = [];
  let emitted = false;
  const flushInline = (trimEnd: boolean): void => {
    const trimmed = trimInlinePieces(context, pieces, { start: !emitted, end: trimEnd });
    pieces = [];
    if (!hasMeaningfulPieces(trimmed)) {
      return;
    }
    children.push(...normalizeInlinePieces(context, trimmed));
    emitted = true;
  };

  if (item.range) {
    const startIndex = lowerBound(nodes, item.range.start);
    for (const segment of lineSegments(
      context,
      nodes,
      startIndex,
      item.range,
      depth,
      buildBlocks,
      banned,
      removed,
    )) {
      if ("block" in segment) {
        flushInline(false);
        children.push(segment.block);
        emitted = true;
      } else {
        pieces.push(...segment.pieces);
      }
    }
  }
  flushInline(true);

  for (const child of item.children) {
    children.push(buildBlock(context, child, nodes, syntax, depth + 1, buildBlocks, removed));
  }
  children.push(...(item.trailingComments ?? []));
  return children;
}

function blockRange(block: VirtualBlock): WikitextRange {
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  for (const item of block.items) {
    if (!item.range) {
      continue;
    }
    start = Math.min(start, item.range.start);
    end = Math.max(end, item.range.end);
  }
  return start <= end ? [start, end] : [0, 0];
}

function assertDepth(context: NormalizeContext, depth: number): void {
  if (depth > context.maxDepth) {
    throw new WikitextParseError(
      "SOURCE_TOO_COMPLEX",
      `Block nesting depth exceeds the limit of ${context.maxDepth}.`,
    );
  }
}

function buildBlock(
  context: NormalizeContext,
  block: VirtualBlock,
  nodes: readonly WikitextSyntaxNode[],
  syntax: WikitextSyntaxNode,
  depth: number,
  buildBlocks: NormalizeBlockBuilder,
  removed: readonly RemovedRange[],
): WikitextNode {
  assertDepth(context, depth);
  const children: WikitextNode[] = block.items.map((item) => {
    const range: WikitextRange = item.range
      ? [item.range.start, item.range.end]
      : [syntax.range[0], syntax.range[1]];
    const type =
      item.tag === "li"
        ? "listItem"
        : item.tag === "dt"
          ? "definitionTerm"
          : "definitionDescription";
    return {
      type,
      id: "",
      children: itemContent(context, item, nodes, syntax, depth, buildBlocks, removed),
      ...nodeLocation(context, { origin: { range } }),
    };
  });

  const range = blockRange(block);
  const location = nodeLocation(context, { origin: { range } });
  if (block.tag === "dl") {
    return {
      type: "definitionList",
      id: "",
      children,
      ...location,
    };
  }
  return {
    type: "list",
    id: "",
    ordered: block.tag === "ol",
    children,
    ...location,
  };
}

export function normalizeList(
  context: NormalizeContext,
  node: WikitextSyntaxNode,
  nodes: readonly WikitextSyntaxNode[],
  buildBlocks: NormalizeBlockBuilder,
  limit: number,
  blockDepth: number,
): ListResult {
  const { positions, source } = context;
  const startIndex = positions.lineAt(node.range[0]);
  const removed = categoryRemovedRanges(source, nodes);
  const invisible = invisibleRanges(nodes, removed);
  const collected: ListLine[] = [];
  let pendingComments: WikitextSyntaxNode[] = [];
  let stop = startIndex;

  /** 消费一个有效行；`break` 表示列表在此结束。 */
  const collect = (line: EffectiveLine): "list" | "comment" | "break" => {
    if (line.hasComment && isBlankAscii(line.text)) {
      // 注释独占行被预处理器连同换行删除，不打断列表；注释节点保留在语义树中。
      pendingComments.push(...commentsInLine(nodes, line.start, line.end));
      return "comment";
    }
    const prefix = LIST_PREFIX.exec(line.text);
    if (!prefix) {
      // 非列表行结束列表：MediaWiki 在该行另起段落或块级结构，后续列表标记开启新列表。
      return "break";
    }
    const contentStart = sourceOffsetOf(line.segments, prefix[0].length, line.end);
    if (collected.length > 0) {
      collected[collected.length - 1]!.trailingComments.push(...pendingComments);
    }
    pendingComments = [];
    collected.push({
      end: line.end,
      contentStart,
      chars: prefix[1]!,
      leadingComments: commentsInLine(nodes, line.start, line.end).filter(
        // 列表起始行之前的注释已由块级主循环输出，这里只取列表内部行首的注释；
        // 标记之后、内容起点之前的注释归入本项，内容起点之后的由行内归一化处理。
        (comment) => comment.range[0] >= node.range[0] && comment.range[1] <= contentStart,
      ),
      trailingComments: [],
    });
    return "list";
  };

  let pending: EffectiveLine | undefined;
  for (let index = startIndex; index < positions.lineCount; index++) {
    const [lineStart, lineEnd] = positions.lineRange(index);
    if (lineStart >= limit) {
      break;
    }
    const end = Math.min(lineEnd, limit);
    const raw = source.slice(lineStart, end);
    const masked = maskInvisibleLine(source, lineStart, end, invisible) ?? {
      // 跨行注释或 include 标签可能改变行结构；这里仍按物理行处理。
      text: raw,
      hasComment: false,
      segments: [{ text: raw, start: lineStart }],
    };
    pending = pending
      ? {
          start: pending.start,
          end,
          text: pending.text + masked.text,
          hasComment: pending.hasComment || masked.hasComment,
          segments: [...pending.segments, ...masked.segments],
        }
      : {
          start: lineStart,
          end,
          text: masked.text,
          hasComment: masked.hasComment,
          segments: [...masked.segments],
        };
    // 分类链接剥离了行尾换行时，本行与下一物理行属于同一个有效行。
    if (end < source.length && source[end] === "\n" && isRemovedOffset(removed, end)) {
      continue;
    }
    const line = pending;
    pending = undefined;
    const result = collect(line);
    if (result === "break") {
      stop = positions.lineAt(line.start);
      break;
    }
    if (result === "list") {
      stop = index + 1;
    }
  }
  if (pending && collect(pending) === "list") {
    stop = positions.lineCount;
  }

  const endOffset = Math.min(
    stop < positions.lineCount ? positions.lineRange(stop)[0] : source.length,
    limit,
  );
  const roots: VirtualBlock[] = [];
  const stack: Array<{ block: VirtualBlock; item: VirtualItem; char: string }> = [];
  let previousPrefix = "";

  for (const line of collected) {
    const chars = [...line.chars];
    // 先检查前缀深度，避免为超深列表构造几层虚拟块后才递归。
    assertDepth(context, blockDepth + chars.length);
    const normalizedPrefix = line.chars.replace(/;/gu, ":");
    const samePrefix = normalizedPrefix === previousPrefix;
    // 同层的 dt/dd 共享 dl；层级变化时按 MediaWiki getCommon 比较原前缀与上次规范化前缀。
    let common = samePrefix ? chars.length : 0;
    while (
      common < chars.length &&
      common < previousPrefix.length &&
      chars[common] === previousPrefix[common]
    ) {
      common++;
    }
    const startDepth = Math.min(common, chars.length - 1);
    if (common > 0 && common < chars.length && chars[common - 1] === ":") {
      const parent = stack[common - 1]!;
      if (parent.item.tag === "dt") {
        const description: VirtualItem = { tag: "dd", children: [] };
        parent.block.items.push(description);
        stack[common - 1] = { block: parent.block, item: description, char: ":" };
      }
    }
    const continuedBlock = startDepth < common ? stack[startDepth]!.block : undefined;
    stack.length = startDepth;

    for (let depth = startDepth; depth < chars.length; depth++) {
      const char = chars[depth]!;
      const tag = listTag(char);
      const parent = depth > 0 ? stack[depth - 1]!.item : undefined;
      const blocks = parent ? parent.children : roots;
      let block = depth === startDepth ? continuedBlock : undefined;
      if (!block) {
        block = { tag, items: [] };
        blocks.push(block);
      }
      const item: VirtualItem = {
        tag: char === ";" ? "dt" : char === ":" ? "dd" : "li",
        children: [],
      };
      block.items.push(item);
      stack[depth] = { block, item, char };
    }

    const deepest = stack[chars.length - 1]!;
    // 定义分隔符在新打开的第一个 `;` 处分拆；前缀未变化时则在当前最深的 `;` 处分拆。
    let splitDepth = -1;
    if (samePrefix) {
      if (deepest.char === ";") {
        splitDepth = chars.length - 1;
      }
    } else {
      splitDepth = chars.findIndex((char, depth) => depth >= common && char === ";");
    }
    const separator =
      splitDepth >= 0 ? findDefinitionSeparator(nodes, line.contentStart, line.end) : undefined;
    const term = separator && splitDepth >= 0 ? stack[splitDepth]! : deepest;
    if (line.leadingComments.length > 0) {
      term.item.leadingComments = line.leadingComments.map((comment) =>
        commentNode(context, comment),
      );
    }
    let lastItem = deepest.item;
    if (separator) {
      term.item.range = { start: line.contentStart, end: separator.range[0] };
      const item: VirtualItem = {
        tag: "dd",
        children: term.item.children.splice(0),
      };
      term.block.items.push(item);
      stack[splitDepth] = { block: term.block, item, char: ":" };
      if (splitDepth + 1 < chars.length) {
        deepest.item.range = { start: separator.range[1], end: line.end };
        lastItem = deepest.item;
      } else {
        item.range = { start: separator.range[1], end: line.end };
        lastItem = item;
      }
    } else {
      deepest.item.range = { start: line.contentStart, end: line.end };
    }
    if (line.trailingComments.length > 0) {
      lastItem.trailingComments = line.trailingComments.map((comment) =>
        commentNode(context, comment),
      );
    }
    previousPrefix = normalizedPrefix;
  }

  return {
    nodes: roots.map((block) =>
      buildBlock(context, block, nodes, node, blockDepth, buildBlocks, removed),
    ),
    endOffset,
  };
}
