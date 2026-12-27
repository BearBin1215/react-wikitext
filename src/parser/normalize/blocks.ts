import type { WikitextNode } from "../../ast/model";
import type { WikitextRange } from "../../core/source/types";
import type { SyntaxRecord } from "../../syntax/model";
import type { NormalizeBlockBuilder, NormalizeBlockOptions, NormalizeContext } from "./context";
import { assertBlockDepth, nodeLocation } from "./context";
import { normalizeList } from "./lists";
import { normalizeTable } from "./tables";
import {
  hasMeaningfulPieces,
  hasVisibleContent,
  enclosingOrigin,
  isTextSyntaxPiece,
  normalizeInlinePieces,
  normalizeInlineSyntax,
  syntaxPiece,
  trimInlinePieces,
  type InlinePiece,
  type ParagraphFormat,
} from "./inline";
import { splitTextLines } from "./text";
import {
  BLOCK_EXT_TAGS,
  INLINE_EXT_TAGS,
  classifyHtmlTag,
  htmlTagName,
  isBlockHtmlClosing,
  isClosingHtml,
  isBlockHtmlStart,
} from "./html";
import { normalizeHtmlBlock, appendContainerWhitespace, type BlockRange } from "./html-block";
import { isPreformattedLine } from "./preformatted";
import { effectiveLines, isReferencesExtension, type EffectiveLines } from "./lines";
import { visibleSpans } from "./removed";
import { SYNTAX_ONLY_TYPES } from "./syntax-types";
import { childOfType } from "./fields";
import { linkLiteral, readLinkTarget, splitTarget } from "./links";
import { isBlockFile } from "./files";
import { REFERENCE_SPACING, type ReferenceSpacing } from "../../ast/referenceSpacing";

function isStandaloneLine(source: string, node: SyntaxRecord): boolean {
  // 只检查相邻空白；同行模板彼此相邻时无需反复扫描整行。
  for (let i = node.range[0] - 1; i >= 0 && source[i] !== "\n"; i--) {
    if (!/\s/u.test(source[i]!)) return false;
  }
  for (let i = node.range[1]; i < source.length && source[i] !== "\n"; i++) {
    if (!/\s/u.test(source[i]!)) return false;
  }
  return true;
}

function paragraphNode(children: WikitextNode[]): WikitextNode {
  const origin = enclosingOrigin(children);
  return { type: "paragraph", id: "", children, ...(origin ? { origin } : {}) };
}

function headingNode(context: NormalizeContext, node: SyntaxRecord): WikitextNode {
  const title = childOfType(node, "heading-title");
  const pieces = trimInlinePieces(context, title?.children.map(syntaxPiece) ?? []);
  // 页内片段与已知自链接仍形成普通章节。被首个目录标记切断的目标已还原为文字。
  const split = title?.children.some(
    ({ type, props }) =>
      type === "link" && props.resume !== undefined && !props.self && props.name !== "",
  );
  const rawLevel = typeof node.props.level === "number" ? node.props.level : 2;
  const level = Math.min(Math.max(Math.round(rawLevel), 1), 6) as 1 | 2 | 3 | 4 | 5 | 6;
  return {
    type: "heading",
    id: "",
    level,
    ...(split ? { data: { wikitextUnsectioned: true } } : {}),
    children: normalizeInlinePieces(context, pieces),
    ...nodeLocation(context, { syntax: node }),
  };
}

function redirectNode(context: NormalizeContext, node: SyntaxRecord): WikitextNode {
  const targetNode = childOfType(node, "redirect-target");
  const targetLink = childOfType(targetNode, "link-target");
  const target =
    targetNode && targetLink
      ? readLinkTarget(context, targetNode, targetLink)
      : splitTarget(
          linkLiteral(context.source.slice(node.range[0], node.range[1]))
            .replace(/^#redirect\s*:?\s*/iu, "")
            .replace(/^\[\[|\]\]$/gu, "")
            .trim(),
        );
  return {
    type: "redirect",
    id: "",
    ...target,
    ...nodeLocation(context, { syntax: node }),
  };
}

interface SpecialResult {
  readonly nodes: readonly WikitextNode[];
  readonly consumedTo?: number;
  readonly nextIndex?: number;
}

function standaloneNode(
  context: NormalizeContext,
  node: SyntaxRecord,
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
  node: SyntaxRecord,
  index: number,
  nodes: readonly SyntaxRecord[],
  depth: number,
  limit: number,
  buildBlocks: NormalizeBlockBuilder,
  containers: BlockRange[],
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
        limit,
        containers,
        htmlClosingBoundary,
      );
      return { nodes: [result.node], consumedTo: result.endOffset, nextIndex: result.nextIndex };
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
      if (!isBlockFile(context, node)) {
        return undefined;
      }
      const [converted, ...controls] = normalizeInlineSyntax(context, [node], { depth, limit });
      return converted?.type === "file"
        ? { nodes: [{ ...converted, block: true }, ...controls], consumedTo: node.range[1] }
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

/** 当前有效行的状态；跨 text token 延续，直到换行事件结束该行。 */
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
function isBannedHtml(node: SyntaxRecord): boolean {
  return node.type === "html" && classifyHtmlTag(htmlTagName(node)) === "banned";
}

/**
 * 节点是否属于行级分段结构：块级 HTML（含未配对的闭合标签）、块级扩展标签
 * 与块级文件。
 */
function breaksParagraphLine(context: NormalizeContext, node: SyntaxRecord): boolean {
  if (node.type === "html") {
    const tag = htmlTagName(node);
    return classifyHtmlTag(tag) === "block" || (tag === "hr" && !isClosingHtml(node));
  }
  if (node.type === "ext") {
    return !isReferencesExtension(node) && BLOCK_EXT_TAGS.has(htmlTagName(node));
  }
  if (node.type === "file") {
    return isBlockFile(context, node);
  }
  return false;
}

interface BlockScope {
  readonly context: NormalizeContext;
  readonly nodes: readonly SyntaxRecord[];
  readonly lines: EffectiveLines;
  readonly blockLines: ReadonlySet<number>;
  readonly tocLines: ReadonlySet<number>;
}

export function normalizeBlocks(
  context: NormalizeContext,
  nodes: readonly SyntaxRecord[],
  limit = context.source.length,
  depth = 0,
  options: NormalizeBlockOptions = {},
): WikitextNode[] {
  const lines = effectiveLines(context, nodes, limit, options.lineStartOffset);
  // 列表项可能在已配对的闭标签之前结束。按整组语法节点标记有效行，避免遗漏下一行的块级内容。
  const blockLines = new Set<number>();
  const tocLines = new Set<number>();
  for (const node of nodes) {
    if (context.explicitTocs.has(node)) tocLines.add(lines.startAt(node.range[0]));
    else if (breaksParagraphLine(context, node)) blockLines.add(lines.startAt(node.range[0]));
  }
  const scope = { context, nodes, lines, blockLines, tocLines };
  const children: WikitextNode[] = [];
  // 暂停父容器的行状态，先构建子容器，保持诊断顺序且不占用 JS 调用栈。
  const stack = [
    buildRange(scope, { start: 0, end: nodes.length, limit, depth, options, children }),
  ];
  while (stack.length) {
    const next = stack.at(-1)!.next();
    if (next.done) stack.pop();
    else stack.push(buildRange(scope, next.value));
  }
  return children;
}

function* buildRange(scope: BlockScope, container: BlockRange): Generator<BlockRange, void> {
  const { context, nodes, lines, blockLines, tocLines } = scope;
  const { start: firstIndex, end: endIndex, depth, limit, options, children: output } = container;
  assertBlockDepth(context, depth);
  const source = context.source;
  const documentRoot = depth === 0;
  const effectiveStart = lines.startAt;
  const firstLine = firstIndex < endIndex ? effectiveStart(nodes[firstIndex]!.range[0]) : -1;
  const containers: BlockRange[] = [];
  const { paragraphMode } = options;
  const cellFirstLine = paragraphMode === "cell";
  const blockGapParagraphs = options.blockGapParagraphs !== false;
  let suppressParagraphs = paragraphMode !== undefined && !cellFirstLine;
  const boundary = options.htmlBoundary;
  const open = boundary && effectiveStart(boundary.open);
  const close = boundary?.close === undefined ? undefined : effectiveStart(boundary.close);
  const isBoundary = (start: number) => start === open || start === close || tocLines.has(start);
  const isBlockLine = (start: number) => isBoundary(start) || blockLines.has(start);
  let cellFirstLineOpen = cellFirstLine;
  const formatting: ParagraphFormat[] = [];
  let buffer: InlinePiece[] = [];
  let pending: PendingParagraph = "none";
  let paragraphOpen = false;
  let referenceGap: ReferenceSpacing | undefined;
  // 文档首行的注释不吞并换行；子容器的首行由开标签、表格分隔符或列表标记占据，第一个换行只结束该行。
  let line: LineState = lineState(!documentRoot, false);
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
    if (!suppressParagraphs || paragraphMode === "caption") {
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
      if (suppressParagraphs) output.push(...children);
      else output.push(paragraphNode(children));
    } else {
      // 分类、行为开关和注释不进入正文；单独成行时保留为根级节点供 HAST 与 playground 消费。
      output.push(...children.filter((child) => child.type !== "text"));
    }
  };

  const flushPreviousLines = (start: number): void => {
    const [head, tail] = splitBufferAt(buffer, start);
    buffer = head;
    flush();
    buffer = tail;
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
   * 每个有效行只在首个节点或文本片段处判定缩进。
   */
  const beginLine = (offset: number): boolean => {
    if (line.pre !== undefined) {
      return line.pre;
    }
    const current = lines.at(offset, limit);
    if (isBoundary(current.start) && !line.detached) {
      // 容器边界和首个显式目录所在行会结束此前各行的段落。
      flush();
      if (referenceGap) referenceGap.endsAtBlock = true;
      pending = "none";
      paragraphOpen = false;
      line.detached = true;
    }
    const suppressed =
      isBlockLine(current.start) ||
      options.disablePreformatted === true ||
      suppressParagraphs ||
      (cellFirstLine && current.start === firstLine);
    line.pre = !suppressed && isPreformattedLine(current, pre.current !== null);
    if (line.pre && current.commentOnly) {
      // 注释独占行被预处理器连同换行删除，已打开的 `<pre>` 直接延续到下一行。
      line.swallow = true;
    } else if (line.pre) {
      const active = (pre.current ??= openPre(current.start, current.end));
      active.end = Math.max(active.end, current.end);
      active.awaitingNewline = true;
      line.trim = true;
    } else if (pre.current) {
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

  const blankLine = (): void => {
    if (suppressParagraphs) {
      return;
    }
    if (referenceGap) {
      referenceGap.blankLinesAfter++;
    }
    if (pending === "none") {
      pending = paragraphOpen ? "break" : "open";
    } else {
      contentLine();
      buffer.push({ kind: "node", node: { type: "lineBreak", id: "" } });
    }
  };

  // 两个块级行之间可跨过一个空行。注释行不计数，独占行的引用列表若无输出则占一个空行。
  let bareThrough = -1;
  const bareRunContinues = (newlineOffset: number): boolean => {
    let offset = newlineOffset + 1;
    if (offset <= bareThrough) return true;
    let blanks = 0;
    while (offset < limit) {
      const next = lines.at(offset, limit);
      if (!next.commentOnly) {
        if (!next.blank) {
          if (!isBlockLine(next.start)) return false;
          bareThrough = next.start;
          return true;
        }
        if (++blanks > 1) return false;
      }
      offset = next.end + 1;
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

  const pushTextPiece = (node: SyntaxRecord, text: string, start: number): void => {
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

  const addTextSpan = (node: SyntaxRecord, start: number, end: number): void => {
    const text = source.slice(start, end);
    for (const segment of splitTextLines(text, start)) {
      if (cellFirstLineOpen && effectiveStart(segment.start) > firstLine) {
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
  const addText = (node: SyntaxRecord, start: number, end: number): void => {
    for (const [from, to] of visibleSpans(start, end, lines.removed)) {
      addTextSpan(node, from, to);
    }
  };

  let consumedUntil = 0;
  for (let index = firstIndex; index < endIndex; index++) {
    const node = nodes[index]!;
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

    if (cellFirstLineOpen && effectiveStart(node.range[0]) > firstLine) {
      endCellFirstLine();
    }

    if (beginLine(node.range[0])) {
      // 预格式化行内的模板、链接、HTML 等仍按行内解析，只由块级规则决定 `<pre>` 包裹。
      if (pre.current) {
        if (isReferencesExtension(node)) pre.current.hasReferences = true;
        pre.current.pieces.push(syntaxPiece(node));
      }
      continue;
    }

    const current = lines.at(node.range[0], limit);
    const startsList = node === current.listStart;
    // 同一段散落文字里的引用区留在行内，准备阶段仅在实际输出引用区时分开两侧文字。
    const references = !startsList && isReferencesExtension(node);
    if (
      references &&
      (line.detached || suppressParagraphs || current.lastReference === undefined)
    ) {
      markVisible();
      buffer.push(syntaxPiece(node));
      continue;
    }
    let special: SpecialResult | "skip" | undefined;
    if (startsList) {
      const result = normalizeList(
        context,
        node,
        nodes,
        buildBlocks,
        lines,
        limit,
        depth,
        containers,
      );
      special = { nodes: result.nodes, consumedTo: result.endOffset };
    } else if (references && current.lastReference !== undefined && current.lastReference > index) {
      // 同行引用区共用一个空行位置，只有整行都没有输出时才计数。
      const group = nodes.slice(index, current.lastReference + 1);
      const children = normalizeInlineSyntax(context, group, { depth, limit });
      special = {
        nodes: [paragraphNode(children)],
        consumedTo: nodes[current.lastReference]!.range[1],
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
        containers,
        boundary?.close,
      );
    }
    if (special === "skip") {
      continue;
    }
    if (special) {
      for (const child of containers) {
        yield options.disablePreformatted
          ? { ...child, options: { ...child.options, disablePreformatted: true } }
          : child;
      }
      containers.length = 0;
      if (special.nextIndex !== undefined) index = special.nextIndex - 1;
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
        flushPreviousLines(current.start);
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
      // wiki 列表本身不改变表题和列表项的分段规则。冒号缩进的表格仍按表格处理。
      if (
        suppressParagraphs &&
        paragraphMode !== "tableInter" &&
        (current.table ||
          node.type === "heading" ||
          node.type === "hr" ||
          breaksParagraphLine(context, node))
      ) {
        suppressParagraphs = false;
      }
      if (special.consumedTo !== undefined) {
        consumedUntil = Math.max(consumedUntil, special.consumedTo);
      }
      // 列表等结构会连同行尾换行一起结束，下一段文本从新行开始；其余块级行的换行仍留在后续文本里。
      const blockEnd = special.consumedTo ?? node.range[1];
      if (cellFirstLineOpen && effectiveStart(blockEnd - 1) > firstLine) {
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
        flushPreviousLines(current.start);
      }
      line.detached = true;
    }

    if (node.type === "comment") {
      line.comment = true;
    } else if (context.explicitTocs.has(node)) {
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
    buffer.push(syntaxPiece(node));
  }

  if ((cellFirstLine || paragraphMode === "caption") && source[limit] === "\n") {
    // 下一单元格、行或表尾标记占用了分隔换行。仅结束当前行，不扩展 td-inner 的来源范围。
    endLine(limit);
  } else if (documentRoot && limit >= source.length && !line.visible && !line.pre) {
    // 根文档在末尾换行之后另有一个空行。
    closePre();
    blankLine();
  }
  if (cellFirstLineOpen) {
    // 首行没有以换行结束（例如单行单元格）：内容仍需直接输出。
    endCellFirstLine();
  }
  // HTML 容器的尾随换行由下方单独补回，不能同时折叠成行内空格。
  if (boundary && suppressParagraphs) buffer = trimInlinePieces(context, buffer, { start: false });
  flush({ bare: line.detached && !blockGapParagraphs });
  if (container.contentStart !== undefined) {
    appendContainerWhitespace(
      output,
      context,
      container.contentStart,
      limit,
      boundary?.close !== undefined,
    );
  }
}
