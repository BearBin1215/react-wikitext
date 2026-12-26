import type {
  WikitextAttribute,
  WikitextFile,
  WikitextNode,
  WikitextOrigin,
  WikitextReference,
  WikitextSyntaxNode,
  WikitextTemplateParameter,
} from "../ast/model";
import { toPlainText } from "../ast/query";
import type { NormalizeBlockOptions, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import {
  BLOCK_EXT_TAGS,
  classifyHtmlTag,
  htmlTagName,
  isClosingHtml,
  isSelfClosingHtml,
  trackBannedTag,
} from "./html";
import {
  childOfType,
  splitTarget,
  syntaxAttributes,
  syntaxRaw,
  syntaxText,
  syntaxTextDecoded,
  unqualifiedName,
} from "./fields";
import { readFileData, galleryCaption } from "./files";
import { needsBlockNormalization } from "./block-policy";
import { decodeLinkTarget } from "../shared/url";
import { isBlankAscii, trimEndAscii, trimStartAscii } from "../shared/whitespace";
import { poemChildren } from "./poem";
import { decodeRawText, decodeText } from "./text";

/** 从语法节点截取文本时需记录起点，以便裁剪后仍能定位源码。 */
type SyntaxPiece =
  | {
      readonly kind: "syntax";
      readonly syntax: WikitextSyntaxNode;
      readonly text: string;
      readonly start: number;
    }
  | { readonly kind: "syntax"; readonly syntax: WikitextSyntaxNode };

export type InlinePiece =
  | SyntaxPiece
  | { readonly kind: "generated"; readonly text: string }
  | { readonly kind: "node"; readonly node: WikitextNode };

interface InlineOptions {
  /** 当前容器在块级树中的深度；容器内的块级回落从这里继续递增。 */
  readonly depth?: number;
  /** 当前容器内容的源码上界。 */
  readonly limit?: number;
  /**
   * 引号状态是否在换行（含 `<br>`）处结束，默认 `true`。
   * MediaWiki 对内链标签整体执行 doQuotes，标签内换行不结束引号格式。
   */
  readonly quoteLinesEnd?: boolean;
  /** 诗内先输出换行元素，再结束当前引号格式。 */
  readonly quoteLinesEndAfterBreak?: boolean;
}

type InlineBuilder = (
  nodes: readonly WikitextSyntaxNode[],
  options?: Pick<InlineOptions, "quoteLinesEnd">,
) => WikitextNode[];

function pieceText(piece: InlinePiece): string | undefined {
  return "text" in piece ? piece.text : undefined;
}

export function isTextSyntaxPiece(
  piece: InlinePiece,
): piece is Extract<InlinePiece, { readonly kind: "syntax"; readonly text: string }> {
  return piece.kind === "syntax" && "text" in piece;
}

export function syntaxPiece(syntax: WikitextSyntaxNode): SyntaxPiece {
  return syntax.type === "text"
    ? { kind: "syntax", syntax, text: syntaxText(syntax), start: syntax.range[0] }
    : { kind: "syntax", syntax };
}

/**
 * 生成父节点的包络来源：取同一文本源内子节点的最小起点与最大终点。
 *
 * 它是“用于块级选中与定位的包含范围”，不保证中间没有间隙；不同文本源的子节点
 * 不参与合并，避免伪造跨源范围。逐字映射请用来源图的片段关系。
 */
export function enclosingOrigin(nodes: readonly WikitextNode[]): WikitextOrigin | undefined {
  let sourceId: string | undefined;
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    if (!node.origin) {
      continue;
    }
    if (sourceId === undefined) {
      sourceId = node.origin.sourceId;
    } else if (sourceId !== node.origin.sourceId) {
      continue;
    }
    start = Math.min(start, node.origin.start);
    end = Math.max(end, node.origin.end);
  }
  return sourceId !== undefined && start <= end ? { sourceId, start, end } : undefined;
}

function makeText(
  context: NormalizeContext,
  value: string,
  syntax: WikitextSyntaxNode,
  range?: { readonly start: number; readonly end: number },
): WikitextNode {
  if (range) {
    const origin: WikitextOrigin = {
      sourceId: context.sourceId,
      start: range.start,
      end: range.end,
      syntaxId: syntax.id,
    };
    return {
      type: "text",
      id: "",
      value,
      ...nodeLocation(context, { origin }),
    };
  }
  return {
    type: "text",
    id: "",
    value,
    ...nodeLocation(context, { syntax }),
  };
}

/**
 * 追加文本，并在需要时按引号状态的行边界分段：先追加换行前的内容，结束当前行的引号状态，再追加剩余部分。
 * `nodeAt` 返回 undefined 表示该段没有内容；来源区间由调用方按原始片段计算。
 */
function appendTextByLine(
  state: InlineState,
  text: string,
  nodeAt: (segment: string, offset: number) => WikitextNode | undefined,
): void {
  const newline = state.quote === "" || !state.quoteLinesEnd ? -1 : text.indexOf("\n");
  if (newline < 0) {
    const node = nodeAt(text, 0);
    if (node) {
      appendNode(state, node);
    }
    return;
  }
  const head = nodeAt(text.slice(0, newline), 0);
  if (head) {
    appendNode(state, head);
  }
  endQuoteLine(state);
  const tail = nodeAt(text.slice(newline), newline);
  if (tail) {
    appendNode(state, tail);
  }
}

/** 追加来自源码的文本；区间由 `start` 与原始文本长度计算。 */
function appendSourceText(
  state: InlineState,
  raw: string,
  syntax: WikitextSyntaxNode,
  start: number,
): void {
  appendTextByLine(state, raw, (segment, offset) => {
    const value = decodeText(segment);
    return value === ""
      ? undefined
      : makeText(state.context, value, syntax, {
          start: start + offset,
          end: start + offset + segment.length,
        });
  });
}

/** 追加生成文本；换行同样结束引号状态。 */
function appendGeneratedText(state: InlineState, text: string): void {
  appendTextByLine(state, text, (segment) =>
    segment === "" ? undefined : { type: "text", id: "", value: segment },
  );
}

/** 分段后可重建的显式格式。开标签的来源只属于它所在的段落。 */
export interface ParagraphFormat {
  readonly tag: string;
  readonly attributes: readonly WikitextAttribute[];
}

const FORMATTING_TAGS = new Set([
  "b",
  "big",
  "code",
  "em",
  "font",
  "i",
  "s",
  "small",
  "strong",
  "u",
]);

/** 跨段重建时，同标签、同属性的活动格式元素只保留最内侧三层。 */
function rememberParagraphFormats(
  formats: ParagraphFormat[],
  frames: readonly InlineFrame[],
): void {
  formats.length = 0;
  if (frames.length === 0) return;
  const counts = new Map<string, number>();
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index]!;
    if (frame.kind !== "html" || !FORMATTING_TAGS.has(frame.tag)) continue;
    const { tag, attributes } = frame;
    if (frames.length > 3) {
      const sorted = attributes.map(({ name, value }) => [name, value] as const);
      // oxlint-disable-next-line unicorn/no-array-sort -- ES2022 不支持 toSorted。
      sorted.sort(([left], [right]) => left.localeCompare(right));
      const key = JSON.stringify([tag, sorted]);
      const count = counts.get(key) ?? 0;
      if (count === 3) continue;
      counts.set(key, count + 1);
    }
    formats.push({ tag, attributes });
  }
  // oxlint-disable-next-line unicorn/no-array-reverse -- 恢复嵌套顺序，复用当前容器的格式数组。
  formats.reverse();
}

interface HtmlFrame extends ParagraphFormat {
  readonly kind: "html";
  readonly children: WikitextNode[];
  readonly syntax?: WikitextSyntaxNode;
}

/** 引号状态机的元素帧：`emphasis` 对应 `''`，`strong` 对应 `'''`。 */
interface QuoteFrame {
  readonly kind: "quote";
  readonly type: "emphasis" | "strong";
  readonly children: WikitextNode[];
}

/** 暂存五连引号之后的内容；闭合引号决定 `b`/`i` 的嵌套顺序。 */
interface BothFrame {
  readonly kind: "both";
  readonly children: WikitextNode[];
}

type InlineFrame = HtmlFrame | QuoteFrame | BothFrame;
type CloseableFrame = HtmlFrame | QuoteFrame;

/** 与 MediaWiki `Parser::doQuotes` 的状态一致；`ib` 表示斜体在外。 */
type QuoteState = "" | "i" | "b" | "ib" | "bi" | "both";

interface InlineState {
  readonly context: NormalizeContext;
  readonly inline: InlineBuilder;
  readonly depth: number;
  readonly limit: number;
  readonly root: WikitextNode[];
  readonly frames: InlineFrame[];
  readonly banned: string[];
  quote: QuoteState;
  readonly quoteLinesEnd: boolean;
  readonly apostrophes: ReadonlySet<WikitextSyntaxNode> | undefined;
}

/**
 * 构造 inline 容器的子节点：含块级结构时回落到块级归一化，
 * 否则继续按行内规则处理。模板参数、ref 内容、文件说明共用这条路径。
 */
function containerChildren(
  context: NormalizeContext,
  state: InlineState,
  nodes: readonly WikitextSyntaxNode[],
  blockOptions?: NormalizeBlockOptions,
): WikitextNode[] {
  if (needsBlockNormalization(nodes)) {
    const limit = nodes.at(-1)?.range[1] ?? state.limit;
    return context.buildBlocks(nodes, limit, state.depth + 1, blockOptions);
  }
  return state.inline(nodes);
}

function currentChildren(state: InlineState): WikitextNode[] {
  const frame = state.frames[state.frames.length - 1];
  return frame ? frame.children : state.root;
}

function appendNode(state: InlineState, node: WikitextNode): void {
  currentChildren(state).push(node);
}

/** 从帧栈推导引号状态；帧被隐式关闭后用它同步。 */
function quoteStateOf(frames: readonly InlineFrame[]): QuoteState {
  const types: QuoteFrame["type"][] = [];
  for (const frame of frames) {
    if (frame.kind === "quote") {
      types.push(frame.type);
    } else if (frame.kind === "both") {
      return "both";
    }
  }
  if (types.length === 2) {
    return types[0] === "emphasis" ? "ib" : "bi";
  }
  if (types.length === 1) {
    return types[0] === "emphasis" ? "i" : "b";
  }
  return "";
}

function quoteNode(
  context: NormalizeContext,
  type: QuoteFrame["type"],
  children: WikitextNode[],
): WikitextNode {
  const origin = enclosingOrigin(children);
  return {
    type,
    id: "",
    ...(origin ? nodeLocation(context, { origin }) : {}),
    children,
  };
}

function frameNode(state: InlineState, frame: CloseableFrame): WikitextNode {
  if (frame.kind === "quote") {
    return quoteNode(state.context, frame.type, frame.children);
  }
  const origin = frame.syntax
    ? nodeLocation(state.context, { syntax: frame.syntax }).origin
    : enclosingOrigin(frame.children);
  return {
    type: "htmlElement",
    id: "",
    tag: frame.tag,
    attributes: frame.attributes,
    selfClosing: false,
    block: false,
    children: frame.children,
    ...(origin ? { origin } : {}),
  };
}

/** 弹出栈顶帧并追加到父级；残留的 `both` 帧按行尾规则关闭。 */
function closeTopFrame(state: InlineState): void {
  const frame = state.frames.pop()!;
  if (frame.kind === "both") {
    if (frame.children.length > 0) {
      appendNode(
        state,
        quoteNode(state.context, "strong", [quoteNode(state.context, "emphasis", frame.children)]),
      );
    }
    state.quote = quoteStateOf(state.frames);
    return;
  }
  // 段首直接遇到闭标签时，没有需要重建的内容。
  if (frame.kind === "html" && !frame.syntax) {
    if (frame.children.length === 0) return;
    state.context.countReconstructedFormat();
  }
  appendNode(state, frameNode(state, frame));
  if (frame.kind === "quote") {
    state.quote = quoteStateOf(state.frames);
  }
}

function openQuote(state: InlineState, type: QuoteFrame["type"]): void {
  state.frames.push({ kind: "quote", type, children: [] });
}

/** 关闭指定类型的引号帧；其上的帧（HTML、内层引号）一并关闭。 */
function closeQuote(state: InlineState, type: QuoteFrame["type"]): void {
  while (state.frames.length > 0) {
    const top = state.frames[state.frames.length - 1]!;
    const target = top.kind === "quote" && top.type === type;
    closeTopFrame(state);
    if (target) {
      return;
    }
  }
}

/** 取出 `both` 帧的内容；其上的帧先关闭，内容归入 `both` 帧。 */
function takeBoth(state: InlineState): WikitextNode[] {
  while (state.frames.length > 0) {
    const top = state.frames[state.frames.length - 1]!;
    if (top.kind === "both") {
      state.frames.pop();
      state.quote = quoteStateOf(state.frames);
      return top.children;
    }
    closeTopFrame(state);
  }
  state.quote = "";
  return [];
}

/** MediaWiki `doQuotes` 的状态转移；`run` 为连续引号数（2/3/5）。 */
function quoteRun(state: InlineState, run: 2 | 3 | 5): void {
  switch (state.quote) {
    case "":
      if (run === 2) {
        openQuote(state, "emphasis");
        state.quote = "i";
      } else if (run === 3) {
        openQuote(state, "strong");
        state.quote = "b";
      } else {
        state.frames.push({ kind: "both", children: [] });
        state.quote = "both";
      }
      return;
    case "i":
      if (run === 2) {
        closeQuote(state, "emphasis");
        state.quote = "";
      } else if (run === 3) {
        openQuote(state, "strong");
        state.quote = "ib";
      } else {
        closeQuote(state, "emphasis");
        openQuote(state, "strong");
        state.quote = "b";
      }
      return;
    case "b":
      if (run === 2) {
        openQuote(state, "emphasis");
        state.quote = "bi";
      } else if (run === 3) {
        closeQuote(state, "strong");
        state.quote = "";
      } else {
        closeQuote(state, "strong");
        openQuote(state, "emphasis");
        state.quote = "i";
      }
      return;
    case "ib":
      if (run === 2) {
        closeQuote(state, "strong");
        closeQuote(state, "emphasis");
        openQuote(state, "strong");
        state.quote = "b";
      } else if (run === 3) {
        closeQuote(state, "strong");
        state.quote = "i";
      } else {
        closeQuote(state, "strong");
        closeQuote(state, "emphasis");
        state.quote = "";
      }
      return;
    case "bi":
      if (run === 2) {
        closeQuote(state, "emphasis");
        state.quote = "b";
      } else if (run === 3) {
        closeQuote(state, "emphasis");
        closeQuote(state, "strong");
        openQuote(state, "emphasis");
        state.quote = "i";
      } else {
        closeQuote(state, "emphasis");
        closeQuote(state, "strong");
        state.quote = "";
      }
      return;
    case "both": {
      const buffer = takeBoth(state);
      if (run === 2) {
        state.frames.push({
          kind: "quote",
          type: "strong",
          children: [quoteNode(state.context, "emphasis", buffer)],
        });
        state.quote = "b";
      } else if (run === 3) {
        state.frames.push({
          kind: "quote",
          type: "emphasis",
          children: [quoteNode(state.context, "strong", buffer)],
        });
        state.quote = "i";
      } else {
        appendNode(
          state,
          quoteNode(state.context, "emphasis", [quoteNode(state.context, "strong", buffer)]),
        );
        state.quote = "";
      }
      return;
    }
  }
}

/** 行尾关闭全部引号状态；未闭合的五连引号输出 `<b><i>…</i></b>`。 */
function endQuoteLine(state: InlineState): void {
  switch (state.quote) {
    case "":
      return;
    case "i":
      closeQuote(state, "emphasis");
      break;
    case "b":
      closeQuote(state, "strong");
      break;
    case "ib":
      closeQuote(state, "strong");
      closeQuote(state, "emphasis");
      break;
    case "bi":
      closeQuote(state, "emphasis");
      closeQuote(state, "strong");
      break;
    case "both": {
      const buffer = takeBoth(state);
      if (buffer.length > 0) {
        appendNode(
          state,
          quoteNode(state.context, "strong", [quoteNode(state.context, "emphasis", buffer)]),
        );
      }
      break;
    }
  }
  state.quote = "";
}

/**
 * 粗体、斜体标记均为奇数时，MediaWiki 将一组三连引号解释为撇号和斜体标记。
 * 同一优先级只选最早的一组。五连引号参与两项计数，但不能拆为撇号。
 */
function findApostrophes(
  context: NormalizeContext,
  pieces: readonly InlinePiece[],
  quoteLinesEnd: boolean,
): ReadonlySet<WikitextSyntaxNode> | undefined {
  const hasMarkers = pieces.some(
    (piece) =>
      piece.kind === "syntax" &&
      (piece.syntax.type === "quote" || piece.syntax.type === "converter"),
  );
  if (!hasMarkers) return undefined;
  let result: Set<WikitextSyntaxNode> | undefined;
  let oddBold = false;
  let oddItalic = false;
  let candidate: WikitextSyntaxNode | undefined;
  let priority = 0;
  let suffix = "";

  function finishLine() {
    if (oddBold && oddItalic && candidate) (result ??= new Set()).add(candidate);
    oddBold = oddItalic = false;
    candidate = undefined;
    priority = 0;
    suffix = "";
  }

  function visit(piece: InlinePiece) {
    if ("text" in piece) {
      const newline = quoteLinesEnd ? piece.text.lastIndexOf("\n") : -1;
      if (newline >= 0) finishLine();
      suffix = (suffix + piece.text.slice(Math.max(newline + 1, piece.text.length - 2))).slice(-2);
      return;
    }
    if (piece.kind === "node") {
      if (quoteLinesEnd && piece.node.type === "lineBreak") finishLine();
      suffix = "";
      return;
    }
    const { syntax } = piece;
    if (syntax.type === "comment") return;
    if (syntax.type === "converter") {
      const children = protectedPieces(context, syntax);
      if (children) {
        for (const child of children) visit(child);
        return;
      }
    }
    if (syntax.type === "quote") {
      const { bold, italic } = syntax.props;
      if (italic === true) oddItalic = !oddItalic;
      if (bold === true) oddBold = !oddBold;
      if (bold === true && italic !== true) {
        // 标题、列表和缩进预格式行在进入行内归一化前可能已裁掉前导空格。
        if (suffix.length < 2 && context.source[syntax.range[0] - suffix.length - 1] === " ") {
          suffix = " " + suffix;
        }
        // Parser::doQuotes 按字节检查前两位，只有空格后的单字节字符优先。
        const single = suffix.at(-2) === " " && suffix.charCodeAt(1) < 128;
        const rank = suffix.endsWith(" ") ? 1 : single ? 3 : 2;
        if (rank > priority) {
          candidate = syntax;
          priority = rank;
        }
      }
    }
    suffix = "";
  }

  for (const piece of pieces) visit(piece);
  finishLine();
  return result;
}

function handleQuote(state: InlineState, syntax: WikitextSyntaxNode): void {
  if (state.apostrophes?.has(syntax)) {
    appendSourceText(state, "'", syntax, syntax.range[0]);
    quoteRun(state, 2);
    return;
  }
  const bold = syntax.props.bold === true;
  const italic = syntax.props.italic === true;
  if (!bold && !italic) {
    return;
  }
  quoteRun(state, bold && italic ? 5 : bold ? 3 : 2);
}

function closeHtmlFrame(state: InlineState, tag: string): void {
  let index = -1;
  for (let cursor = state.frames.length - 1; cursor >= 0; cursor--) {
    const frame = state.frames[cursor]!;
    if (frame.kind === "html" && frame.tag === tag) {
      index = cursor;
      break;
    }
  }
  if (index < 0) {
    return;
  }
  // MediaWiki 重建被交错闭合打断的格式标签，使后续正文继续保留格式。
  const reopen = state.frames
    .slice(index + 1)
    .filter((frame): frame is HtmlFrame => frame.kind === "html" && FORMATTING_TAGS.has(frame.tag));
  while (state.frames.length - 1 > index) {
    closeTopFrame(state);
  }
  closeTopFrame(state);
  for (const frame of reopen) {
    state.frames.push({ kind: "html", tag: frame.tag, attributes: frame.attributes, children: [] });
  }
}

function handleHtml(state: InlineState, syntax: WikitextSyntaxNode): void {
  const tag = htmlTagName(syntax);
  const kind = classifyHtmlTag(tag);
  const closing = isClosingHtml(syntax);
  const selfClosing = isSelfClosingHtml(syntax);
  if (kind === "drop") {
    return;
  }
  if (closing && kind === "block") {
    return;
  }
  if (kind === "banned") {
    if (closing) {
      trackBannedTag(state.banned, tag, true, selfClosing);
      return;
    }
    if (state.banned.length === 0) {
      appendNode(state, {
        type: "htmlElement",
        id: "",
        tag,
        attributes: syntaxAttributes(syntax),
        selfClosing: true,
        block: false,
        blocked: true,
        children: [],
        ...nodeLocation(state.context, { syntax }),
      });
    }
    trackBannedTag(state.banned, tag, false, selfClosing);
    return;
  }
  if (state.banned.length > 0) {
    if (kind !== "unknown" && kind !== "block") {
      trackBannedTag(state.banned, tag, closing, selfClosing);
    }
    return;
  }
  if (kind === "void" || selfClosing) {
    appendNode(state, {
      type: "htmlElement",
      id: "",
      tag,
      attributes: syntaxAttributes(syntax),
      selfClosing: true,
      block: false,
      children: [],
      ...nodeLocation(state.context, { syntax }),
    });
    return;
  }
  if (kind === "inline") {
    if (closing) {
      closeHtmlFrame(state, tag);
      return;
    }
    state.frames.push({
      kind: "html",
      tag,
      attributes: syntaxAttributes(syntax),
      children: [],
      syntax,
    });
    return;
  }
  appendNode(state, unknownNode(state.context, syntax));
}

const INVISIBLE_TYPES = new Set(["category", "behaviorSwitch", "comment"]);

export function hasVisibleContent(nodes: readonly WikitextNode[]): boolean {
  return nodes.some(
    (node) =>
      !INVISIBLE_TYPES.has(node.type) && (node.type !== "text" || !isBlankAscii(node.value)),
  );
}

function linkLabel(state: InlineState, label: WikitextSyntaxNode | undefined): WikitextNode[] {
  if (!label) return [];
  const children = state.inline(
    label.children,
    label.type === "link-text" ? { quoteLinesEnd: false } : undefined,
  );
  // MediaWiki 在链接解析后才移除防转换标记。用带来源的空文本区分显式空标签和缺省标签。
  if (childOfType(label, "converter") && !hasVisibleContent(children)) {
    children.unshift(makeText(state.context, "", label));
  }
  return children;
}

/** MediaWiki 的 pipe trick：`[[Page (context)|]]` 显示 Page，命名空间不进入标签。 */
function pipeTrickLabel(target: string): string | undefined {
  if (target.includes("#")) {
    return undefined;
  }
  const text = target.startsWith(":") ? target.slice(1) : target;
  const colon = text.indexOf(":");
  const page = text.slice(colon >= 0 ? colon + 1 : 0);
  // 仅匹配后缀前的一个空白，其余交给 trim，避免在连续空白上逐个起点回溯。
  const suffix = /(?:[ \t]\([^()]*\)|[ \t]（[^（）]*）|,[ \t][^,]*)$/u.exec(page);
  return suffix ? page.slice(0, suffix.index).trim() || undefined : undefined;
}

function linkNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextNode {
  const targetNode = childOfType(syntax, "link-target");
  const target = syntaxTextDecoded(targetNode ?? syntax).trim();
  const textNode = childOfType(syntax, "link-text");
  const label = linkLabel(state, textNode);
  if (label.length === 0) {
    // 只解码自动生成的标签，保留目标与来源。孤立的百分号不影响其余转义。
    const decoded = decodeLinkTarget(target);
    const labelText = (textNode && pipeTrickLabel(decoded)) ?? decoded.replace(/^:/u, "");
    if (labelText) label.push(makeText(context, labelText, targetNode ?? syntax));
  }
  const { page, fragment } = splitTarget(target);
  return {
    type: "link",
    id: "",
    kind: "internal",
    target,
    ...(page === undefined ? {} : { page }),
    ...(fragment === undefined ? {} : { fragment }),
    children: label,
    ...nodeLocation(context, { syntax }),
  };
}

function externalLinkNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextNode {
  const urlNode = childOfType(syntax, "ext-link-url");
  const textNode = childOfType(syntax, "ext-link-text");
  const target = syntaxTextDecoded(urlNode ?? syntax).trim();
  return {
    type: "link",
    id: "",
    kind: "external",
    target,
    children: linkLabel(state, textNode),
    ...nodeLocation(context, { syntax }),
  };
}

function freeExternalLinkNode(context: NormalizeContext, syntax: WikitextSyntaxNode): WikitextNode {
  const target = syntaxTextDecoded(syntax).trim();
  return {
    type: "link",
    id: "",
    kind: "bareExternal",
    target,
    children: [makeText(context, target, syntax)],
    ...nodeLocation(context, { syntax }),
  };
}

function templateParameters(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextTemplateParameter[] {
  const parameters: WikitextTemplateParameter[] = [];
  let anonymousIndex = 0;
  for (const child of syntax.children) {
    if (child.type !== "parameter") {
      continue;
    }
    const anonymous = child.props.anon === true;
    if (anonymous) {
      anonymousIndex++;
    }
    const value = childOfType(child, "parameter-value");
    parameters.push({
      type: "templateParameter",
      id: "",
      name: typeof child.props.name === "string" ? child.props.name : "",
      anonymous,
      ...(anonymous ? { index: anonymousIndex } : {}),
      children: value ? containerChildren(context, state, value.children) : [],
      ...nodeLocation(context, { syntax: child }),
    });
  }
  return parameters;
}

function templateNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextNode {
  const name = typeof syntax.props.name === "string" ? syntax.props.name : "";
  return {
    type: "template",
    id: "",
    name,
    displayName: unqualifiedName(syntax),
    children: templateParameters(context, syntax, state),
    ...nodeLocation(context, { syntax }),
  };
}

function parserFunctionNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextNode {
  const name = typeof syntax.props.name === "string" ? syntax.props.name : "";
  return {
    type: "parserFunction",
    id: "",
    name,
    children: templateParameters(context, syntax, state),
    ...nodeLocation(context, { syntax }),
  };
}

function argumentNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextNode {
  const name = syntaxTextDecoded(childOfType(syntax, "arg-name")).trim();
  const defaultValue = childOfType(syntax, "arg-default");
  return {
    type: "argument",
    id: "",
    name,
    children: defaultValue ? containerChildren(context, state, defaultValue.children) : [],
    ...nodeLocation(context, { syntax }),
  };
}

function fileNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextFile {
  const data = readFileData(context, syntax, (nodes) =>
    state.inline(nodes).map(toPlainText).join("").trim(),
  );
  return {
    type: "file",
    id: "",
    name: data.name,
    parameters: data.parameters,
    captionKind: data.captionKind,
    attributes: syntaxAttributes(syntax),
    children: containerChildren(context, state, data.captionNodes),
    ...nodeLocation(context, { syntax }),
  };
}

function referenceNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextReference {
  const attributes = syntaxAttributes(syntax);
  const name = attributes.find((attribute) => attribute.name === "name")?.value ?? undefined;
  const group = attributes.find((attribute) => attribute.name === "group")?.value ?? undefined;
  const inner = childOfType(syntax, "ext-inner");
  const raw = syntaxRaw(context, inner);
  // Cite 区分空白源码和空白实体。比如 &#32; 会被视为脚注内容。
  const hasBody = /[^ \t\r\n\v]/u.test(raw);
  return {
    type: "reference",
    id: "",
    ...(name === undefined ? {} : { name }),
    ...(group === undefined ? {} : { group }),
    attributes,
    raw: decodeRawText(raw),
    children:
      inner && hasBody
        ? containerChildren(context, state, inner.children, {
            paragraphMode: "listItem",
            blockGapParagraphs: false,
          })
        : [],
    ...nodeLocation(context, { syntax }),
  };
}

function preSource(context: NormalizeContext, inner: WikitextSyntaxNode): string {
  const read = (node: WikitextSyntaxNode): string => {
    const pieces = node.type === "converter" && protectedPieces(context, node);
    if (!pieces) return syntaxRaw(context, node);
    return pieces.map((piece) => ("text" in piece ? piece.text : read(piece.syntax))).join("");
  };
  return inner.children
    .map(read)
    .join("")
    .replace(/<nowiki>([\s\S]*?)<\/nowiki>/giu, "$1");
}

function extensionNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
  name: string,
): WikitextNode {
  const inner = childOfType(syntax, "ext-inner");
  const raw = name === "pre" && inner ? preSource(context, inner) : syntaxRaw(context, inner);
  const children: WikitextNode[] = [];
  if (name === "references" && inner) {
    for (const child of inner.children) {
      if (child.type === "ext" && child.props.name === "ref") {
        children.push(referenceNode(context, child, state));
      }
    }
  }
  if (name === "gallery" && inner) {
    for (const item of inner.children) {
      if (item.type === "gallery-image") children.push(fileNode(context, item, state));
      if (item.type === "gallery-link") {
        // 非文件页保留站内链接和图注。两者是兄弟节点，图注里的链接不会嵌进另一个锚点。
        const link = linkNode(context, item, state);
        const caption = galleryCaption(item);
        const line: WikitextNode[] = caption.length
          ? [link, { type: "text", id: "", value: " " }, ...state.inline(caption)]
          : [link];
        children.push({
          type: "paragraph",
          id: "",
          children: line,
          ...nodeLocation(context, { syntax: item }),
        });
      }
    }
  }
  if (name === "poem" && inner) {
    // Poem 扩展先把换行换成 `<br>` 再解析内部 wikitext，内容需要按行重建。
    children.push(...poemChildren(context, inner, state.depth, state.limit));
  }
  return {
    type: "extension",
    id: "",
    name,
    attributes: syntaxAttributes(syntax),
    selfClosing: isSelfClosingHtml(syntax),
    block: BLOCK_EXT_TAGS.has(name),
    raw: decodeRawText(raw),
    children,
    ...nodeLocation(context, { syntax }),
  };
}

function unknownNode(context: NormalizeContext, syntax: WikitextSyntaxNode): WikitextNode {
  return {
    type: "unknown",
    id: "",
    parserType: syntax.type,
    value: syntaxRaw(context, syntax),
    block: false,
    ...nodeLocation(context, { syntax }),
  };
}

/** 无标志时只接受单段正文，R 标志则将整组规则视为原文。 */
function protectedPieces(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
): SyntaxPiece[] | undefined {
  const [flags, ...rules] = syntax.children;
  const firstRule = rules[0];
  if (flags?.type !== "converter-flags" || firstRule?.type !== "converter-rule") return undefined;

  if (flags.children.length === 0) {
    const [body] = firstRule.children;
    return rules.length === 1 &&
      firstRule.children.length === 1 &&
      body?.type === "converter-rule-to"
      ? body.children.map(syntaxPiece)
      : undefined;
  }
  if (syntaxRaw(context, flags).trim() !== "R") return undefined;

  // 解析器将 =>、: 和 ; 留在字段之间，按源码区间补回分隔符。
  const pieces: SyntaxPiece[] = [];
  let cursor = firstRule.range[0];
  for (const rule of rules) {
    for (const field of rule.children) {
      if (cursor < field.range[0]) {
        pieces.push({
          kind: "syntax",
          syntax,
          text: context.source.slice(cursor, field.range[0]),
          start: cursor,
        });
      }
      for (const child of field.children) pieces.push(syntaxPiece(child));
      cursor = field.range[1];
    }
  }
  return pieces;
}

function inlineConversion(
  state: InlineState,
  syntax: WikitextSyntaxNode,
): WikitextNode | undefined {
  const { context } = state;
  switch (syntax.type) {
    case "include":
    case "noinclude":
      // 页面视图隐藏 includeonly 整个 token；noinclude/onlyinclude 的标签不进入正文。
      return undefined;
    case "link":
      return linkNode(context, syntax, state);
    case "ext-link":
      return externalLinkNode(context, syntax, state);
    case "free-ext-link":
      return freeExternalLinkNode(context, syntax);
    case "template":
      return templateNode(context, syntax, state);
    case "magic-word":
      return parserFunctionNode(context, syntax, state);
    case "arg":
      return argumentNode(context, syntax, state);
    case "file":
      return fileNode(context, syntax, state);
    case "ext": {
      const name = (typeof syntax.props.name === "string" ? syntax.props.name : "").toLowerCase();
      if (name === "ref") {
        return referenceNode(context, syntax, state);
      }
      return extensionNode(context, syntax, state, name);
    }
    case "magic-link": {
      const value = syntaxTextDecoded(syntax);
      return value ? makeText(context, value, syntax) : undefined;
    }
    case "category": {
      const target = typeof syntax.props.name === "string" ? syntax.props.name : "";
      const sortKey = syntaxTextDecoded(childOfType(syntax, "link-text")).trim();
      return {
        type: "category",
        id: "",
        target,
        ...(sortKey ? { sortKey } : {}),
        ...nodeLocation(context, { syntax }),
      };
    }
    case "double-underscore":
      return {
        type: "behaviorSwitch",
        id: "",
        name: typeof syntax.props.name === "string" ? syntax.props.name : "",
        ...nodeLocation(context, { syntax }),
      };
    case "comment":
      return {
        type: "comment",
        id: "",
        value: syntaxText(syntax),
        ...nodeLocation(context, { syntax }),
      };
    default:
      return unknownNode(context, syntax);
  }
}

function appendSyntaxPiece(state: InlineState, piece: SyntaxPiece): void {
  const { syntax } = piece;
  if (state.banned.length > 0 && syntax.type !== "html") return;
  if (isTextSyntaxPiece(piece)) {
    appendSourceText(state, piece.text, syntax, piece.start);
    return;
  }
  if (syntax.type === "quote") return handleQuote(state, syntax);
  if (syntax.type === "html") return handleHtml(state, syntax);
  if (syntax.type === "converter") {
    const children = protectedPieces(state.context, syntax);
    if (children) {
      // 复用外层行内状态，使引号和 HTML 格式可以跨越定界符。
      for (const child of children) appendSyntaxPiece(state, child);
      return;
    }
  }
  const node = inlineConversion(state, syntax);
  if (node) appendNode(state, node);
}

export function normalizeInlinePieces(
  context: NormalizeContext,
  pieces: readonly InlinePiece[],
  options: InlineOptions & {
    formatting?: ParagraphFormat[];
  } = {},
): WikitextNode[] {
  const depth = options.depth ?? 0;
  const limit = options.limit ?? context.source.length;
  const quoteLinesEnd = options.quoteLinesEnd ?? true;
  const quoteLinesEndAfterBreak = options.quoteLinesEndAfterBreak ?? false;
  const state: InlineState = {
    context,
    inline: (nodes, inlineOptions) =>
      normalizeInlineSyntax(context, nodes, {
        quoteLinesEnd,
        quoteLinesEndAfterBreak,
        ...inlineOptions,
        depth,
        limit,
      }),
    depth,
    limit,
    quoteLinesEnd,
    apostrophes: findApostrophes(context, pieces, quoteLinesEnd),
    root: [],
    frames: options.formatting?.map((format) => ({ ...format, kind: "html", children: [] })) ?? [],
    banned: [],
    quote: "",
  };

  for (const piece of pieces) {
    if (piece.kind === "generated") {
      // 生成文本不写 `origin/position`，避免指向无关源码。
      appendGeneratedText(state, piece.text);
      continue;
    }
    if (piece.kind === "node") {
      const endsQuote = piece.node.type === "lineBreak" && quoteLinesEnd;
      if (endsQuote && !quoteLinesEndAfterBreak) {
        endQuoteLine(state);
      }
      appendNode(state, piece.node);
      // `<br>` 同样是换行，引号状态是否在此结束与文本换行遵循同一选项。
      if (endsQuote && quoteLinesEndAfterBreak) {
        endQuoteLine(state);
      }
      continue;
    }
    appendSyntaxPiece(state, piece);
  }

  endQuoteLine(state);
  if (options.formatting) rememberParagraphFormats(options.formatting, state.frames);
  while (state.frames.length > 0) {
    closeTopFrame(state);
  }
  return state.root;
}

/** 判断片段是否包含会进入正文的内容；非文本片段视为有内容。 */
export function hasMeaningfulPieces(pieces: readonly InlinePiece[]): boolean {
  return pieces.some((piece) => {
    const text = pieceText(piece);
    return text === undefined || !isBlankAscii(text);
  });
}

/**
 * 从一端裁剪空白，尾部注释不阻止裁剪段末换行。首个目录标记会分段，保留紧邻它的正文空格。
 * 裁剪带 `start` 的片段时同步前移起点，保证区间仍指向真实源码。
 */
function trimSide(context: NormalizeContext, pieces: InlinePiece[], fromEnd: boolean): void {
  let index = fromEnd ? pieces.length - 1 : 0;
  while (index >= 0 && index < pieces.length) {
    const piece = pieces[index]!;
    if (
      piece.kind === "syntax" &&
      ((fromEnd && piece.syntax.type === "comment") ||
        piece.syntax.type === "category" ||
        (piece.syntax.type === "double-underscore" && piece.syntax !== context.explicitToc))
    ) {
      index += fromEnd ? -1 : 1;
      continue;
    }
    const text = pieceText(piece);
    if (text === undefined) {
      return;
    }
    const trimmed = fromEnd ? trimEndAscii(text) : trimStartAscii(text);
    if (trimmed === "") {
      pieces.splice(index, 1);
      if (fromEnd) {
        index--;
      }
      continue;
    }
    if (trimmed.length !== text.length && isTextSyntaxPiece(piece)) {
      pieces[index] = fromEnd
        ? { ...piece, text: trimmed }
        : { ...piece, text: trimmed, start: piece.start + text.length - trimmed.length };
    }
    return;
  }
}

/**
 * 去掉行内片段的边缘空白；保留块级 HTML 两侧空格时只裁剪需要的一端。
 * 只裁剪 ASCII 空白，与 MediaWiki 的 `trim()` 一致；U+3000 等 Unicode 空白属于正文。
 */
export function trimInlinePieces(
  context: NormalizeContext,
  pieces: readonly InlinePiece[],
  options: { readonly start?: boolean; readonly end?: boolean } = {},
): InlinePiece[] {
  const result = pieces.slice();
  if (options.start ?? true) {
    trimSide(context, result, false);
  }
  if (options.end ?? true) {
    trimSide(context, result, true);
  }
  return result;
}

/** 行内语法节点入口；`depth/limit` 用于容器内的块级回落。 */
export function normalizeInlineSyntax(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  options: InlineOptions,
): WikitextNode[] {
  return normalizeInlinePieces(context, nodes.map(syntaxPiece), options);
}
