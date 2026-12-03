import type { WikitextNode, WikitextRange, WikitextSyntaxNode } from "../ast/model";
import { WikitextParseError } from "../ast/errors";
import type { NormalizeBlockOptions, NormalizeContext } from "./context";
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
} from "./inline";
import { decodeText, splitTextLines } from "./text";
import {
  BLOCK_EXT_TAGS,
  INLINE_EXT_TAGS,
  classifyHtmlTag,
  htmlTagName,
  isBlockHtmlStart,
} from "./html";
import { normalizeHtmlBlock, type BuildBlockNodes } from "./html-block";
import { analyzePreformattedLine, commentRanges } from "./preformatted";
import { childOfType, parseFileData, splitTarget, syntaxTextDecoded } from "./fields";
import { fileLayoutIsBlock } from "../ast/file-options";

const SYNTAX_ONLY_TYPES = new Set([
  "heading-trail",
  "table-syntax",
  "html-attrs",
  "html-attr",
  "html-attr-dirty",
  "table-attrs",
  "table-attr",
  "table-attr-dirty",
  "ext-attrs",
  "ext-attr",
  "ext-attr-dirty",
  "attr-key",
  "attr-value",
  "parameter-key",
  "parameter-value",
  "magic-word-name",
  "template-name",
  "arg-name",
  "arg-default",
  "redirect-syntax",
  "redirect-target",
  "link-target",
  "link-text",
  "ext-link-url",
  "ext-link-text",
  "ext-inner",
  "td-inner",
]);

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
): WikitextNode | undefined {
  const converted = normalizeInlineSyntax(context, [node])[0];
  if (!converted) {
    return undefined;
  }
  const standalone = isStandaloneLine(context.source, node);
  if (converted.type === "template" || converted.type === "parserFunction") {
    if (!standalone) {
      return undefined;
    }
    return { ...converted, block: true };
  }
  if (node.type === "ext") {
    const name = (typeof node.props.name === "string" ? node.props.name : "").toLowerCase();
    if (BLOCK_EXT_TAGS.has(name)) {
      return converted;
    }
    if (!standalone || INLINE_EXT_TAGS.has(name)) {
      return undefined;
    }
    // 没有专门展示且独立成行的扩展按块级源码卡片处理，避免被并入前后段落。
    return converted.type === "extension" ? { ...converted, block: true } : undefined;
  }
  return undefined;
}

function specialBlock(
  context: NormalizeContext,
  node: WikitextSyntaxNode,
  index: number,
  nodes: readonly WikitextSyntaxNode[],
  depth: number,
  limit: number,
  buildBlocks: BuildBlockNodes,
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
      const result = normalizeHtmlBlock(context, nodes, index, depth, buildBlocks);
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
        nodes: [
          normalizeTable(
            context,
            node,
            (inner, innerLimit, innerDepth, innerOptions) =>
              buildBlocks(inner, innerLimit, innerDepth, innerOptions),
            depth + 1,
          ),
        ],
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
      const converted = normalizeInlineSyntax(context, [node])[0];
      return converted?.type === "file"
        ? { nodes: [{ ...converted, block: true }], consumedTo: node.range[1] }
        : undefined;
    }
    case "template":
    case "magic-word":
    case "ext": {
      const converted = standaloneNode(context, node);
      return converted ? { nodes: [converted], consumedTo: node.range[1] } : undefined;
    }
    default:
      return undefined;
  }
}

const INVISIBLE_TYPES = new Set(["category", "behaviorSwitch", "comment"]);

function hasVisibleContent(nodes: readonly WikitextNode[]): boolean {
  return nodes.some(
    (node) => !INVISIBLE_TYPES.has(node.type) && (node.type !== "text" || node.value.trim() !== ""),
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
  /** 本行出现可见内容（文本、链接、模板、类别、块级结构等）。 */
  visible: boolean;
  comment: boolean;
  /** 本行出现行为开关（双下划线魔术字）；只含开关的行视为空行，且不吞并行尾换行。 */
  hasSwitch: boolean;
  /** 本行是否紧接换行开始；注释独占行只在这种情况下连同换行吞并。 */
  beganAfterNewline: boolean;
  /** 行首空格预格式化；未判定时为 undefined。 */
  pre?: boolean;
  /** 预格式化行还需要去掉注释删除后的第一个前导空格。 */
  trim?: boolean;
  /** 只含注释的预格式化行连同换行一起吞并，不向 `<pre>` 追加空行。 */
  swallow?: boolean;
}

function lineState(visible: boolean, beganAfterNewline: boolean): LineState {
  return { visible, comment: false, hasSwitch: false, beganAfterNewline };
}

/** 已打开的预格式化块；空值表示当前没有 `<pre>`。 */
interface PreState {
  readonly pieces: InlinePiece[];
  /** 源码包含范围；逐行推进到最后一个预格式化行。 */
  start: number;
  end: number;
  /** 最后一个预格式化行还没有被换行结束；关闭或被 `limit` 截断时需要补上尾随换行。 */
  awaitingNewline: boolean;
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
  const output: WikitextNode[] = [];
  let buffer: InlinePiece[] = [];
  let pending: PendingParagraph = "none";
  let paragraphOpen = false;
  // 文档首行的注释不吞并换行；子容器的首行由开标签、表格分隔符或列表标记占据，第一个换行只结束该行。
  let line: LineState = lineState(!documentRoot, false);
  const comments = commentRanges(nodes);
  // 预格式化块的收集状态放在持有对象里：闭包改写字段不受局部窄化影响。
  const pre: { current: PreState | null } = { current: null };

  // 嵌套容器继承 `disablePreformatted`（`blockquote` 内的 `div` 同样禁用），
  // 但首行抑制只属于单元格自身，不向嵌套容器继承。
  const buildBlocks: BuildBlockNodes = (inner, innerLimit, innerDepth, innerOptions) =>
    normalizeBlocks(context, inner, innerLimit, innerDepth, {
      ...options,
      ...innerOptions,
      suppressFirstLinePre: innerOptions?.suppressFirstLinePre,
    });

  const pushPreNewline = (): void => {
    const state = pre.current;
    if (!state) {
      return;
    }
    state.pieces.push({ kind: "generated", text: "\n", reason: "pre-newline" });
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
    output.push({
      type: "preformatted",
      id: "",
      children,
      ...nodeLocation(context, { origin: { range } }),
    });
  };

  const flush = (): void => {
    closePre();
    buffer = trimInlinePieces(buffer);
    if (!hasMeaningfulPieces(buffer)) {
      buffer = [];
      return;
    }
    const children = normalizeInlinePieces(context, buffer, { depth, limit });
    if (hasVisibleContent(children)) {
      output.push(paragraphNode(context, children));
    } else {
      // 分类、行为开关和注释不进入正文；单独成行时保留为根级节点供 HAST 与 playground 消费。
      output.push(...children.filter((child) => child.type !== "text"));
    }
    buffer = [];
  };

  const openPre = (lineStart: number, lineEnd: number): PreState => {
    pending = "none";
    // 与 MediaWiki 一致：遇到预格式化行时先关闭当前段落。
    flush();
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
    const [lineStart, lineEnd] = positions.lineRange(lineIndex);
    const suppressed =
      options.disablePreformatted === true ||
      (options.suppressFirstLinePre === true && lineIndex === firstLineIndex);
    const analysis = suppressed
      ? { pre: false, commentOnly: false }
      : analyzePreformattedLine(context, comments, lineStart, lineEnd, pre.current !== null);
    line.pre = analysis.pre;
    if (analysis.commentOnly && pre.current) {
      // 注释独占行被预处理器连同换行删除，已打开的 `<pre>` 直接延续到下一行。
      line.swallow = true;
    } else if (analysis.pre) {
      const active = (pre.current ??= openPre(lineStart, lineEnd));
      active.end = Math.max(active.end, lineEnd);
      active.awaitingNewline = true;
      line.trim = true;
    } else if (pre.current) {
      closePre();
    }
    return analysis.pre;
  };

  const contentLine = (): void => {
    if (pending === "break") {
      flush();
    }
    pending = "none";
    paragraphOpen = true;
  };

  const pushLineBreak = (): void => {
    buffer.push({ kind: "node", node: { type: "lineBreak", id: "" } });
  };

  const blankLine = (): void => {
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

  const endLine = (): void => {
    if (line.pre) {
      if (!line.swallow) {
        pushPreNewline();
      }
      line = lineState(false, true);
      return;
    }
    if (line.visible) {
      contentLine();
    } else if (line.comment && !line.hasSwitch && line.beganAfterNewline) {
      // 注释独占行按 MediaWiki 预处理器规则连同换行吞并；注释节点仍留在语义树中。
    } else {
      blankLine();
    }
    line = lineState(false, true);
  };

  const markVisible = (): void => {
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

  const addText = (node: WikitextSyntaxNode, start: number, end: number): void => {
    const text = source.slice(start, end);
    for (const segment of splitTextLines(text, start)) {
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
          endLine();
        }
        continue;
      }
      if (!line.visible && !BLANK_TEXT.test(segment.text)) {
        markVisible();
      }
      pushTextPiece(node, segment.hasNewline ? `${segment.text}\n` : segment.text, segment.start);
      if (segment.hasNewline) {
        endLine();
      }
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

    if (beginLine(node.range[0])) {
      // 预格式化行内的模板、链接、HTML 等仍按行内解析，只由块级规则决定 `<pre>` 包裹。
      pre.current?.pieces.push(...piecesFromNodes([node]));
      continue;
    }

    const special = specialBlock(context, node, index, nodes, depth, limit, buildBlocks);
    if (special === "skip") {
      continue;
    }
    if (special) {
      pending = "none";
      flush();
      paragraphOpen = false;
      output.push(...special.nodes);
      if (special.consumedTo !== undefined) {
        consumedUntil = Math.max(consumedUntil, special.consumedTo);
      }
      // 列表等结构会连同行尾换行一起结束，下一段文本从新行开始；其余块级行的换行仍留在后续文本里。
      const blockEnd = special.consumedTo ?? node.range[1];
      line = lineState(source[blockEnd - 1] !== "\n", true);
      continue;
    }

    if (node.type === "comment") {
      line.comment = true;
    } else if (node.type === "double-underscore") {
      line.hasSwitch = true;
    } else {
      markVisible();
    }
    buffer.push(...piecesFromNodes([node]));
  }

  if (documentRoot && limit >= source.length && !line.visible) {
    // MediaWiki 的 explode 会在末尾换行后补一个空行；只在文档根补计，子容器末尾的空行按普通空行处理。
    blankLine();
  }
  flush();
  return output;
}
