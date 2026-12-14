import type { WikitextNode, WikitextRange, WikitextSyntaxNode } from "../ast/model";
import { WikitextParseError } from "../ast/errors";
import type { NormalizeBlockBuilder, NormalizeBlockOptions, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import { normalizeList } from "./lists";
import { normalizeTable } from "./tables";
import {
  hasMeaningfulPieces,
  enclosingOrigin,
  isTextSyntaxPiece,
  normalizeInlinePieces,
  normalizeInlineSyntax,
  piecesFromNodes,
  trimInlinePieces,
  type InlinePiece,
  type ParagraphFormat,
} from "./inline";
import { decodeText, splitTextLines } from "./text";
import {
  BLOCK_EXT_TAGS,
  INLINE_EXT_TAGS,
  classifyHtmlTag,
  htmlTagName,
  isBlockHtmlClosing,
  isBlockHtmlStart,
} from "./html";
import { normalizeHtmlBlock } from "./html-block";
import { analyzePreformattedLine, invisibleRanges } from "./preformatted";
import { categoryRemovedRanges, visibleSpans } from "./removed";
import { SYNTAX_ONLY_TYPES } from "./syntax-types";
import { childOfType, parseFileData, splitTarget, syntaxTextDecoded } from "./fields";
import { fileLayoutIsBlock } from "../ast/file-options";
import { isBlankAscii } from "../shared/whitespace";
import { REFERENCE_SPACING, type ReferenceSpacing } from "../shared/referenceSpacing";

function isStandaloneLine(source: string, node: WikitextSyntaxNode): boolean {
  let start = node.range[0];
  while (start > 0 && source[start - 1] !== "\n") {
    start--;
  }
  let end = node.range[1];
  while (end < source.length && source[end] !== "\n") {
    end++;
  }
  return (
    source.slice(start, node.range[0]).trim() === "" &&
    source.slice(node.range[1], end).trim() === ""
  );
}

function paragraphNode(context: NormalizeContext, children: readonly WikitextNode[]): WikitextNode {
  const origin = enclosingOrigin(children);
  const location = origin ? nodeLocation(context, { origin }) : {};
  return { type: "paragraph", id: "", children: [...children], ...location };
}

function headingNode(context: NormalizeContext, node: WikitextSyntaxNode): WikitextNode {
  const title = childOfType(node, "heading-title");
  const pieces = trimInlinePieces(
    context,
    piecesFromNodes(title?.children ?? [], { textForTextNodes: true }),
  );
  const rawLevel = typeof node.props.level === "number" ? node.props.level : 2;
  const level = Math.min(Math.max(Math.round(rawLevel), 1), 6) as 1 | 2 | 3 | 4 | 5 | 6;
  return {
    type: "heading",
    id: "",
    level,
    children: normalizeInlinePieces(context, pieces),
    ...nodeLocation(context, { syntax: node }),
  };
}

function redirectNode(context: NormalizeContext, node: WikitextSyntaxNode): WikitextNode {
  const targetNode = childOfType(node, "redirect-target");
  const targetLink = childOfType(targetNode, "link-target");
  const target = targetLink
    ? syntaxTextDecoded(targetLink).trim()
    : decodeText(context.source.slice(node.range[0], node.range[1]))
        .replace(/^#redirect\s*:?\s*/iu, "")
        .replace(/^\[\[|\]\]$/gu, "")
        .trim();
  const { page, fragment } = splitTarget(target);
  return {
    type: "redirect",
    id: "",
    target,
    ...(page === undefined ? {} : { page }),
    ...(fragment === undefined ? {} : { fragment }),
    ...nodeLocation(context, { syntax: node }),
  };
}

interface SpecialResult {
  readonly nodes: readonly WikitextNode[];
  readonly consumedTo?: number;
}

function standaloneNode(
  context: NormalizeContext,
  node: WikitextSyntaxNode,
  depth: number,
  limit: number,
): WikitextNode | undefined {
  if (node.type === "ext") {
    const name = htmlTagName(node);
    if (
      !BLOCK_EXT_TAGS.has(name) &&
      (name === "ref" || INLINE_EXT_TAGS.has(name) || !isStandaloneLine(context.source, node))
    ) {
      return undefined;
    }
  } else if (!isStandaloneLine(context.source, node)) {
    return undefined;
  }
  const converted = normalizeInlineSyntax(context, [node], { depth, limit })[0];
  return converted?.type === "template" ||
    converted?.type === "parserFunction" ||
    converted?.type === "extension"
    ? { ...converted, block: true }
    : undefined;
}

function specialBlock(
  context: NormalizeContext,
  node: WikitextSyntaxNode,
  index: number,
  nodes: readonly WikitextSyntaxNode[],
  depth: number,
  limit: number,
  buildBlocks: NormalizeBlockBuilder,
  htmlClosingBoundary?: number,
): SpecialResult | "skip" | undefined {
  switch (node.type) {
    case "html": {
      const tag = htmlTagName(node);
      if (classifyHtmlTag(tag) === "drop") {
        return "skip";
      }
      if (!isBlockHtmlStart(node)) {
        return undefined;
      }
      const result = normalizeHtmlBlock(
        context,
        nodes,
        index,
        depth,
        buildBlocks,
        limit,
        htmlClosingBoundary,
      );
      return { nodes: [result.node], consumedTo: result.endOffset };
    }
    case "list":
    case "dd": {
      const result = normalizeList(context, node, nodes, buildBlocks, limit, depth);
      return {
        nodes: result.nodes,
        consumedTo: Math.min(result.endOffset, limit),
      };
    }
    case "table":
      return {
        nodes: [normalizeTable(context, node, buildBlocks, depth + 1)],
        consumedTo: Math.min(node.range[1], limit),
      };
    case "heading":
      return { nodes: [headingNode(context, node)] };
    case "hr":
      return {
        nodes: [{ type: "thematicBreak", id: "", ...nodeLocation(context, { syntax: node }) }],
      };
    case "redirect":
      return { nodes: [redirectNode(context, node)] };
    case "file": {
      const data = parseFileData(context, node);
      if (!fileLayoutIsBlock(data.parameters)) {
        return undefined;
      }
      const converted = normalizeInlineSyntax(context, [node], { depth, limit })[0];
      return converted?.type === "file"
        ? { nodes: [{ ...converted, block: true }], consumedTo: node.range[1] }
        : undefined;
    }
    case "template":
    case "magic-word":
    case "ext": {
      const converted = standaloneNode(context, node, depth, limit);
      return converted ? { nodes: [converted], consumedTo: node.range[1] } : undefined;
    }
    default:
      return undefined;
  }
}

const INVISIBLE_TYPES = new Set(["category", "behaviorSwitch", "comment"]);

function hasVisibleContent(nodes: readonly WikitextNode[]): boolean {
  return nodes.some(
    (node) =>
      !INVISIBLE_TYPES.has(node.type) && (node.type !== "text" || !isBlankAscii(node.value)),
  );
}

/** 没有内容、也不带自闭合标记的行内元素；未闭合的行内标签在断开段落时会生成这种空元素。 */
function isEmptyInlineElement(node: WikitextNode): boolean {
  return (
    node.type === "htmlElement" && !node.block && !node.selfClosing && node.children.length === 0
  );
}

/** 只含空格或制表符的行视为空行，与 MediaWiki 段落规则一致。 */
const BLANK_TEXT = /^[ \t]*$/u;

/**
 * 待定的段落标签，对应 MediaWiki `BlockLevelPass` 的 `pendingPTag`：
 * `open` 表示待开段落（`<p>`），`break` 表示待分段（`</p><p>`）。
 */
type PendingParagraph = "none" | "open" | "break";

/** 当前物理行的状态；跨 text token 延续，直到换行事件结束该行。 */
interface LineState {
  /** 本行出现可见内容或块级边界。 */
  visible: boolean;
  comment: boolean;
  /** 本行出现不产生正文的行为开关。只含这些开关的行视为空行。 */
  hasSwitch: boolean;
  /** 本行是否紧接换行开始；注释独占行只在这种情况下连同换行吞并。 */
  beganAfterNewline: boolean;
  /**
   * 散落文字状态：块级结构之后的同行文字与后续块级行标签前的文字连续处理，
   * 可延续到后续仍含块级结构的行；是否包成段落由 `blockGapParagraphs` 决定。
   */
  detached: boolean;
  /** 行首空格预格式化；未判定时为 undefined。 */
  pre?: boolean;
  /** 预格式化行还需要去掉注释删除后的第一个前导空格。 */
  trim?: boolean;
  /** 行内只有空白、注释和引用列表时，记录最后一个列表的语法节点下标。 */
  lastReference?: number;
  /** 只含注释的预格式化行连同换行一起吞并，不向 `<pre>` 追加空行。 */
  swallow?: boolean;
}

function lineState(visible: boolean, beganAfterNewline: boolean): LineState {
  return { visible, comment: false, hasSwitch: false, beganAfterNewline, detached: false };
}

/** 已打开的预格式化块；空值表示当前没有 `<pre>`。 */
interface PreState {
  readonly pieces: InlinePiece[];
  hasReferences?: boolean;
  /** 源码包含范围；逐行推进到最后一个预格式化行。 */
  start: number;
  end: number;
  /** 最后一个预格式化行还没有被换行结束；关闭或被 `limit` 截断时需要补上尾随换行。 */
  awaitingNewline: boolean;
}

/**
 * 把段落缓冲在 `boundary` 处切成“此前各行”与“本行标签前”两部分。
 * 合并过的文本片段按源码偏移切分；空行生成的 `lineBreak` 等节点片段属于此前各行。
 */
function splitBufferAt(
  buffer: readonly InlinePiece[],
  boundary: number,
): [InlinePiece[], InlinePiece[]] {
  const head: InlinePiece[] = [];
  const tail: InlinePiece[] = [];
  let tailStarted = false;
  for (const piece of buffer) {
    if (tailStarted) {
      tail.push(piece);
      continue;
    }
    if (piece.kind === "node") {
      head.push(piece);
      continue;
    }
    const start = isTextSyntaxPiece(piece)
      ? piece.start
      : piece.kind === "syntax"
        ? piece.syntax.range[0]
        : 0;
    if (start >= boundary) {
      tailStarted = true;
      tail.push(piece);
      continue;
    }
    if (isTextSyntaxPiece(piece)) {
      const end = piece.start + piece.text.length;
      if (end > boundary) {
        const cut = boundary - piece.start;
        head.push({ ...piece, text: piece.text.slice(0, cut) });
        tail.push({ ...piece, text: piece.text.slice(cut), start: boundary });
        tailStarted = true;
        continue;
      }
    }
    // 跨行的非文本节点按起点归入此前各行，避免把同一节点拆成两段。
    head.push(piece);
  }
  return [head, tail];
}

/** 禁止标签对：整个标签对的内容被丢弃，不参与行级分段。 */
function isBannedHtml(node: WikitextSyntaxNode): boolean {
  return node.type === "html" && classifyHtmlTag(htmlTagName(node)) === "banned";
}

/** 行内引用列表由 HAST 阶段按实际输出分段；独占行仍保留段落边界。 */
function isReferencesExtension(node: WikitextSyntaxNode): boolean {
  return node.type === "ext" && htmlTagName(node) === "references";
}

/** 行首的注释和引用列表可能消失。按剩余内容判断缩进，并记录可跨过的空行。 */
function markedParagraphLines(context: NormalizeContext, nodes: readonly WikitextSyntaxNode[]) {
  const { positions, source } = context;
  const lines = new Map<
    number,
    { last: number; lastReference?: number; indented: boolean; blank: boolean }
  >();
  let first = -1;
  let last = -1;
  let cursor = 0;
  let lastReference: number | undefined;
  let indented: boolean | undefined;
  for (const [index, node] of nodes.entries()) {
    if (node.type !== "comment" && !isReferencesExtension(node)) continue;
    const [start, end] = node.range;
    const line = positions.lineAt(start);
    if (line !== last) {
      first = line;
      cursor = positions.lineRange(line)[0];
      lastReference = undefined;
      indented = undefined;
    }
    last = positions.lineAt(end);
    if (first < 0 || !BLANK_TEXT.test(source.slice(cursor, start))) {
      first = -1;
      continue;
    }
    if (cursor < start) indented ??= source[cursor] === " ";
    cursor = end;
    if (node.type !== "comment") lastReference = index;
    const blank = BLANK_TEXT.test(source.slice(end, positions.lineRange(last)[1]));
    const space = indented ?? source[end] === " ";
    if (blank || (space && (lastReference !== undefined || first !== last))) {
      lines.set(first, { last, lastReference, indented: space, blank });
    }
  }
  return lines;
}

/**
 * 节点是否属于行级分段结构：块级 HTML（含未配对的闭合标签）、块级扩展标签
 * 与块级文件。
 */
function breaksParagraphLine(context: NormalizeContext, node: WikitextSyntaxNode): boolean {
  if (node.type === "html") {
    return !isBannedHtml(node) && (isBlockHtmlClosing(node) || isBlockHtmlStart(node));
  }
  if (node.type === "ext") {
    return !isReferencesExtension(node) && BLOCK_EXT_TAGS.has(htmlTagName(node));
  }
  if (node.type === "file") {
    return fileLayoutIsBlock(parseFileData(context, node).parameters);
  }
  return false;
}

export function normalizeBlocks(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  limit = context.source.length,
  depth = 0,
  options: NormalizeBlockOptions = {},
): WikitextNode[] {
  if (depth > context.maxDepth) {
    throw new WikitextParseError(
      "SOURCE_TOO_COMPLEX",
      `Block nesting depth exceeds the limit of ${context.maxDepth}.`,
    );
  }
  const source = context.source;
  const { positions } = context;
  const documentRoot = depth === 0;
  const firstLineIndex = nodes[0] ? positions.lineAt(nodes[0].range[0]) : -1;
  const cellFirstLine = options.cellFirstLine === true;
  const blockGapParagraphs = options.blockGapParagraphs !== false;
  let suppressParagraphs = options.suppressParagraphs;
  const boundaryLines = new Set<number>();
  if (options.htmlBoundary) {
    boundaryLines.add(positions.lineAt(options.htmlBoundary.open));
    if (options.htmlBoundary.close !== undefined) {
      boundaryLines.add(positions.lineAt(options.htmlBoundary.close));
    }
  }
  let cellFirstLineOpen = cellFirstLine;
  const output: WikitextNode[] = [];
  const formatting: ParagraphFormat[] = [];
  let buffer: InlinePiece[] = [];
  let pending: PendingParagraph = "none";
  let paragraphOpen = false;
  let referenceGap: ReferenceSpacing | undefined;
  // 文档首行的注释不吞并换行；子容器的首行由开标签、表格分隔符或列表标记占据，第一个换行只结束该行。
  let line: LineState = lineState(!documentRoot, false);
  // 分类链接与其左侧的换行不参与行级分段；这些字符在文本片段与预格式化判定中一并忽略。
  const removed = categoryRemovedRanges(source, nodes);
  const invisible = invisibleRanges(nodes, removed);
  // 散落文字可以延续到仍含块级结构的后续行；预先标记这些行，行尾据此判断是否延续。
  const blockLines = new Set(boundaryLines);
  const markedLines = markedParagraphLines(context, nodes);
  for (const node of nodes) {
    if (node === context.explicitToc) {
      // 保留整行行内语法以支持跨标记的格式，同时断开前后物理行。
      const tocLine = positions.lineAt(node.range[0]);
      boundaryLines.add(tocLine);
      blockLines.add(tocLine);
    } else if (breaksParagraphLine(context, node)) {
      blockLines.add(positions.lineAt(node.range[0]));
    }
  }
  // 预格式化块的收集状态放在持有对象里：闭包改写字段不受局部窄化影响。
  const pre: { current: PreState | null } = { current: null };

  // 嵌套容器继承 `disablePreformatted`（`blockquote` 内的 `div` 同样禁用），
  // 但首行语义与散落文字分段只属于当前容器，不向嵌套容器继承。
  const buildBlocks: NormalizeBlockBuilder = (inner, innerLimit, innerDepth, innerOptions) =>
    normalizeBlocks(context, inner, innerLimit, innerDepth, {
      disablePreformatted: options.disablePreformatted,
      ...innerOptions,
    });

  const pushPreNewline = (): void => {
    const state = pre.current;
    if (!state) {
      return;
    }
    state.pieces.push({ kind: "generated", text: "\n" });
    state.awaitingNewline = false;
  };

  const closePre = (): void => {
    const state = pre.current;
    if (!state) {
      return;
    }
    if (state.awaitingNewline) {
      pushPreNewline();
    }
    const range: WikitextRange = [state.start, state.end];
    const children = normalizeInlinePieces(context, state.pieces, { depth, limit });
    pre.current = null;
    // 有输出的引用区会提前结束缩进。块尾缩进空行可能需要与后面的普通空行合并计数。
    if (state.hasReferences) {
      referenceGap = { paragraphOpen: false, pending: "none", blankLinesAfter: 0 };
    }
    output.push({
      type: "preformatted",
      id: "",
      children,
      ...(referenceGap ? { data: { [REFERENCE_SPACING]: referenceGap } } : {}),
      ...nodeLocation(context, { origin: { range } }),
    });
  };

  /** 正文与容器边界上的散落文字共用行内格式，进入独立块时结束其作用域。 */
  const flush = ({ bare = false, trimEnd = true, dropEmptyInline = false } = {}): void => {
    closePre();
    if (!suppressParagraphs) {
      buffer = trimInlinePieces(context, buffer, { end: trimEnd });
    }
    if (!hasMeaningfulPieces(buffer)) {
      buffer = [];
      return;
    }
    const children = normalizeInlinePieces(context, buffer, { depth, limit, formatting });
    buffer = [];
    if (bare || (dropEmptyInline && children.every(isEmptyInlineElement))) {
      output.push(...children);
      return;
    }
    if (hasVisibleContent(children)) {
      output.push(...(suppressParagraphs ? children : [paragraphNode(context, children)]));
    } else {
      // 分类、行为开关和注释不进入正文；单独成行时保留为根级节点供 HAST 与 playground 消费。
      output.push(...children.filter((child) => child.type !== "text"));
    }
  };

  const openPre = (lineStart: number, lineEnd: number): PreState => {
    referenceGap = undefined;
    pending = "none";
    // 与 MediaWiki 一致：遇到预格式化行时先关闭当前段落。
    flush();
    formatting.length = 0;
    paragraphOpen = false;
    return { pieces: [], start: lineStart, end: lineEnd, awaitingNewline: false };
  };

  /**
   * 判定当前物理行是否按行首空格进入预格式化；每行只判定一次。
   */
  const beginLine = (offset: number): boolean => {
    if (line.pre !== undefined) {
      return line.pre;
    }
    const lineIndex = positions.lineAt(offset);
    if (boundaryLines.has(lineIndex) && !line.detached) {
      // 容器边界和首个显式目录所在行会结束此前各行的段落。
      flush();
      if (referenceGap) referenceGap.endsAtBlock = true;
      pending = "none";
      paragraphOpen = false;
      line.detached = true;
    }
    const [lineStart, lineEnd] = positions.lineRange(lineIndex);
    const marked = markedLines.get(lineIndex);
    if (marked?.blank) line.lastReference = marked.lastReference;
    const suppressed =
      blockLines.has(lineIndex) ||
      options.disablePreformatted === true ||
      suppressParagraphs !== undefined ||
      (cellFirstLine && lineIndex === firstLineIndex);
    const preOpen = pre.current !== null;
    if (suppressed) {
      line.pre = false;
    } else if (marked) {
      line.swallow = marked.blank && marked.lastReference === undefined;
      line.pre = line.swallow ? preOpen : marked.indented && (preOpen || !marked.blank);
    } else {
      const analysis = analyzePreformattedLine(context, invisible, lineStart, lineEnd, preOpen);
      line.pre = analysis.pre;
      line.swallow = analysis.commentOnly;
    }
    if (line.pre && !line.swallow) {
      const active = (pre.current ??= openPre(lineStart, lineEnd));
      active.end = Math.max(active.end, lineEnd);
      active.awaitingNewline = true;
      line.trim = true;
    } else if (!line.pre && pre.current) {
      closePre();
    }
    return line.pre;
  };

  const contentLine = (): void => {
    if (pending === "break") {
      flush();
    }
    pending = "none";
    paragraphOpen = true;
  };

  /** 缓冲区最后一个文本片段是否以换行结束；注释等非文本片段不参与判断。 */
  const bufferEndsWithNewline = (): boolean => {
    for (let index = buffer.length - 1; index >= 0; index--) {
      const piece = buffer[index]!;
      if (!isTextSyntaxPiece(piece)) {
        continue;
      }
      return piece.text.endsWith("\n");
    }
    return false;
  };

  /** 结束单元格首行：首行内容直接输出，后续行按普通分段处理。 */
  const endCellFirstLine = (): void => {
    flush({ bare: true, trimEnd: !bufferEndsWithNewline() });
    paragraphOpen = false;
    pending = "none";
    cellFirstLineOpen = false;
    line = lineState(false, true);
  };

  /**
   * 输出块级结构前的文字：单元格首行与不包段落的容器直接输出，其余按段落处理。
   * `forceParagraph` 供禁止标签使用：即使容器不包段落，它们仍按标签位置结束段落。
   */
  const flushBeforeBlock = (dropEmptyInline = false, forceParagraph = false): void => {
    flush({ bare: cellFirstLineOpen || (!forceParagraph && !blockGapParagraphs), dropEmptyInline });
  };

  const pushLineBreak = (): void => {
    buffer.push({ kind: "node", node: { type: "lineBreak", id: "" } });
  };

  const blankLine = (): void => {
    if (suppressParagraphs) {
      return;
    }
    if (referenceGap) {
      referenceGap.blankLinesAfter++;
    }
    if (pending === "break") {
      flush();
      pushLineBreak();
      paragraphOpen = true;
      pending = "none";
    } else if (pending === "open") {
      pushLineBreak();
      paragraphOpen = true;
      pending = "none";
    } else if (paragraphOpen) {
      pending = "break";
    } else {
      pending = "open";
    }
  };

  // 两个块级行之间可跨过一个空行。注释行不计数，独占行的引用列表若无输出则占一个空行。
  let bareThrough = -1;
  const bareRunContinues = (newlineOffset: number): boolean => {
    let lineIndex = positions.lineAt(newlineOffset + 1);
    if (lineIndex <= bareThrough) return true;
    let blanks = 0;
    while (lineIndex < positions.lineCount) {
      const [start, end] = positions.lineRange(lineIndex);
      if (start >= limit) {
        return false;
      }
      const gap = markedLines.get(lineIndex);
      if (gap?.blank) {
        if (gap.lastReference !== undefined) blanks++;
        lineIndex = gap.last;
      } else if (BLANK_TEXT.test(source.slice(start, Math.min(end, limit)))) {
        blanks++;
      } else {
        if (!blockLines.has(lineIndex)) return false;
        bareThrough = lineIndex;
        return true;
      }
      if (blanks > 1) return false;
      lineIndex++;
    }
    return false;
  };

  /**
   * 注释独占行吞并时，删除该行留下的空白与换行，
   * 避免折叠出多余空格（对齐 MediaWiki 预处理器）。
   */
  const dropCommentLine = (newlineOffset: number): void => {
    const last = buffer[buffer.length - 1];
    if (
      last &&
      isTextSyntaxPiece(last) &&
      last.text.endsWith("\n") &&
      last.start + last.text.length === newlineOffset + 1
    ) {
      const text = last.text.slice(0, -1);
      if (text === "") {
        buffer.pop();
      } else {
        buffer[buffer.length - 1] = { ...last, text };
      }
    }
    for (let index = buffer.length - 1; index >= 0; index--) {
      const piece = buffer[index]!;
      if (!isTextSyntaxPiece(piece)) {
        continue;
      }
      const trimmed = piece.text.replace(/[ \t]+$/u, "");
      if (trimmed !== piece.text) {
        if (trimmed === "") {
          buffer.splice(index, 1);
        } else {
          buffer[index] = { ...piece, text: trimmed };
        }
      }
      const current = buffer[index];
      if (current && isTextSyntaxPiece(current) && current.text.endsWith("\n")) {
        break;
      }
    }
  };

  const endLine = (newlineOffset: number): void => {
    if (cellFirstLineOpen) {
      // 这里处理的换行都属于首行；之后的文本段与语法节点会先结束首行。
      endCellFirstLine();
      return;
    }
    if (line.pre) {
      if (!line.swallow) {
        pushPreNewline();
      }
      line = lineState(false, true);
      return;
    }
    if (!line.visible && line.comment && !line.hasSwitch && line.beganAfterNewline) {
      // 注释独占行不分段；注释节点仍留在语义树中。
      dropCommentLine(newlineOffset);
      const detached = line.detached;
      line = lineState(false, true);
      line.detached = detached;
      return;
    }
    if (line.detached) {
      if (!referenceGap && bareRunContinues(newlineOffset)) {
        // 散落文字延续到下一块级行：本行行尾文字与下一行标签前的文字同属一段，空行不参与分段计数。
        line = lineState(false, true);
        line.detached = true;
        return;
      }
      // 块级结构之后的同行文字到此结束，下一行重新开始分段。
      flush({ bare: !blockGapParagraphs });
      paragraphOpen = false;
      pending = "none";
      line = lineState(false, true);
      return;
    }
    if (line.visible) {
      contentLine();
    } else {
      blankLine();
    }
    line = lineState(false, true);
  };

  const markVisible = (): void => {
    referenceGap = undefined;
    if (line.visible) {
      return;
    }
    line.visible = true;
    contentLine();
  };

  const pushTextPiece = (node: WikitextSyntaxNode, text: string, start: number): void => {
    const last = buffer[buffer.length - 1];
    if (
      last &&
      isTextSyntaxPiece(last) &&
      last.syntax === node &&
      last.start + last.text.length === start
    ) {
      // 合并同一 text token 的相邻行，避免每个物理行都生成独立文本节点。
      buffer[buffer.length - 1] = { ...last, text: last.text + text };
      return;
    }
    buffer.push({ kind: "syntax", syntax: node, text, start });
  };

  const addTextSpan = (node: WikitextSyntaxNode, start: number, end: number): void => {
    const text = source.slice(start, end);
    for (const segment of splitTextLines(text, start)) {
      if (cellFirstLineOpen && positions.lineAt(segment.start) > firstLineIndex) {
        // 首行在跨行节点内部结束：按物理行近似，把已缓冲内容作为首行内容直接输出。
        endCellFirstLine();
      }
      if (beginLine(segment.start)) {
        // 注释独占行整行被吞并，行内空白不进入 `<pre>`。
        if (!line.swallow) {
          let lineText = segment.text;
          let lineStart = segment.start;
          if (line.trim === true && lineText.length > 0) {
            // 只去掉注释删除后的第一个前导空格，其余缩进与行尾空白都保留。
            if (lineText.startsWith(" ")) {
              lineText = lineText.slice(1);
              lineStart++;
            }
            line.trim = false;
          }
          if (lineText.length > 0) {
            pre.current?.pieces.push({
              kind: "syntax",
              syntax: node,
              text: lineText,
              start: lineStart,
            });
          }
        }
        if (segment.hasNewline) {
          endLine(segment.start + segment.text.length);
        }
        continue;
      }
      if (!line.visible && !BLANK_TEXT.test(segment.text)) {
        markVisible();
      }
      pushTextPiece(node, segment.hasNewline ? `${segment.text}\n` : segment.text, segment.start);
      if (segment.hasNewline) {
        endLine(segment.start + segment.text.length);
      }
    }
  };

  /** 按剥离区间切分后逐段处理文本；被剥离的换行不结束当前行。 */
  const addText = (node: WikitextSyntaxNode, start: number, end: number): void => {
    for (const [from, to] of visibleSpans(start, end, removed)) {
      addTextSpan(node, from, to);
    }
  };

  let consumedUntil = 0;
  for (const [index, node] of nodes.entries()) {
    if (node.range[0] >= limit) {
      break;
    }
    if (node.range[1] <= consumedUntil) {
      continue;
    }
    if (node.type === "text") {
      const start = Math.max(node.range[0], consumedUntil);
      const end = Math.min(node.range[1], limit);
      if (start < end) {
        addText(node, start, end);
      }
      continue;
    }
    if (node.range[0] < consumedUntil || SYNTAX_ONLY_TYPES.has(node.type)) {
      continue;
    }

    if (cellFirstLineOpen && positions.lineAt(node.range[0]) > firstLineIndex) {
      endCellFirstLine();
    }

    if (beginLine(node.range[0])) {
      // 预格式化行内的模板、链接、HTML 等仍按行内解析，只由块级规则决定 `<pre>` 包裹。
      if (pre.current) {
        if (isReferencesExtension(node)) pre.current.hasReferences = true;
        pre.current.pieces.push(...piecesFromNodes([node]));
      }
      continue;
    }

    // 同一段散落文字里的引用列表留在行内，准备阶段仅在实际输出列表时分开两侧文字。
    const references = isReferencesExtension(node);
    if (references && (line.detached || suppressParagraphs || line.lastReference === undefined)) {
      markVisible();
      buffer.push(...piecesFromNodes([node]));
      continue;
    }
    // 同行列表共用一个空行位置，只有整行都没有输出时才计数。
    let special: SpecialResult | "skip" | undefined;
    if (references && line.lastReference !== undefined && line.lastReference > index) {
      const group = nodes.slice(index, line.lastReference + 1);
      const children = normalizeInlineSyntax(context, group, { depth, limit });
      special = {
        nodes: [paragraphNode(context, children)],
        consumedTo: nodes[line.lastReference]!.range[1],
      };
    } else {
      special = specialBlock(
        context,
        node,
        index,
        nodes,
        depth,
        limit,
        buildBlocks,
        options.htmlClosingBoundary,
      );
    }
    if (special === "skip") {
      continue;
    }
    if (special) {
      const spacing: ReferenceSpacing | undefined = references
        ? { paragraphOpen, pending, blankLinesAfter: 0 }
        : undefined;
      pending = "none";
      const banned = isBannedHtml(node);
      // 同一行可能出现多个块级结构；先记下处理前的状态，禁止标签不会清除它。
      const wasDetached = line.detached;
      if (banned) {
        // 禁止标签对不从行首断开段落，仍按标签位置结束段落。
        flushBeforeBlock(false, true);
      } else if (line.detached) {
        // 散落文字从上一行延续下来：行尾文字与本行标签前的文字同属一段散落文字，不从行首断开。
        flushBeforeBlock();
      } else {
        // MediaWiki 按行应用段落规则：块级结构出现在一行中间时，段落从该行行首断开，
        // 标签前的本行文字按容器的散落文字规则输出。
        const boundary = positions.lineRange(positions.lineAt(node.range[0]))[0];
        const [head, tail] = splitBufferAt(buffer, boundary);
        buffer = head;
        flush();
        buffer = tail;
        flushBeforeBlock(true);
      }
      // 独占一行的空引用列表等同于空行，不能提前结束两侧的格式。
      if (!spacing) formatting.length = 0;
      paragraphOpen = false;
      for (const child of special.nodes) {
        output.push(
          spacing ? { ...child, data: { ...child.data, [REFERENCE_SPACING]: spacing } } : child,
        );
      }
      referenceGap = spacing;
      if (suppressParagraphs === "listItem" && isBlockHtmlStart(node) && !banned) {
        suppressParagraphs = undefined;
      }
      if (special.consumedTo !== undefined) {
        consumedUntil = Math.max(consumedUntil, special.consumedTo);
      }
      // 列表等结构会连同行尾换行一起结束，下一段文本从新行开始；其余块级行的换行仍留在后续文本里。
      const blockEnd = special.consumedTo ?? node.range[1];
      if (cellFirstLineOpen && positions.lineAt(blockEnd - 1) > firstLineIndex) {
        // 块级结构本身跨过首行，单元格首行到此结束。
        endCellFirstLine();
      }
      // 标题的 heading-trail 只吸收末尾分隔换行之前的空行，下一换行仍结束标题所在行。
      line = lineState(node.type === "heading" || source[blockEnd - 1] !== "\n", true);
      if (line.visible && (wasDetached || !banned)) {
        // 块级结构之后的同行文字进入散落文字状态；禁止标签不会清除已有的散落文字状态。
        line.detached = true;
      }
      continue;
    }

    if (isBlockHtmlClosing(node)) {
      // 未配对的块级闭合标签同样从行首断开段落；标签前后的本行文字连续输出。
      if (!line.detached) {
        const boundary = positions.lineRange(positions.lineAt(node.range[0]))[0];
        const [head, tail] = splitBufferAt(buffer, boundary);
        buffer = head;
        flush();
        buffer = tail;
      }
      line.detached = true;
    }

    if (node.type === "comment") {
      line.comment = true;
    } else if (node === context.explicitToc) {
      markVisible();
    } else if (node.type === "double-underscore") {
      line.hasSwitch = true;
    } else if (node.type === "category") {
      // 分类链接不产生输出：既不使本行成为内容行，也不清除引用列表的占位本身。
      if (referenceGap) {
        referenceGap.blankLinesAfter = 0;
      }
    } else {
      markVisible();
    }
    buffer.push(...piecesFromNodes([node]));
  }

  if (documentRoot && limit >= source.length && !line.visible && !line.pre) {
    // MediaWiki 的 explode 会在末尾换行后补一个空行；只在文档根补计，子容器末尾的空行按普通空行处理。
    closePre();
    blankLine();
  }
  if (cellFirstLineOpen) {
    // 首行没有以换行结束（例如单行单元格）：内容仍需直接输出。
    endCellFirstLine();
  }
  flush({ bare: line.detached && !blockGapParagraphs });
  return output;
}
