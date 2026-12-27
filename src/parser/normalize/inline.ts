import type { WikitextAttribute } from "../../core/html";
import type {
  WikitextFile,
  WikitextNode,
  WikitextOrigin,
  WikitextReference,
  WikitextTemplateParameter,
} from "../../ast/model";
import type { WikitextRange } from "../../core/source/types";
import type { SyntaxRecord } from "../../syntax/model";
import { toPlainText } from "../../query/nodes";
import type { LinkContinuation, NormalizeBlockOptions, NormalizeContext } from "./context";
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
  syntaxAttributes,
  syntaxRaw,
  syntaxText,
  syntaxTextDecoded,
  titleName,
  unqualifiedName,
} from "./fields";
import { readFileData, galleryCaption } from "./files";
import { needsBlockNormalization } from "./block-policy";
import { fieldName } from "../../lexical/template";
import { readLinkTarget } from "./links";
import { isBlankAscii, trimEndAscii, trimStartAscii } from "../../core/whitespace";
import { switchTarget, tocChildren } from "./toc";
import { poemChildren } from "./poem";
import { decodeRawText, decodeText } from "./text";
import {
  inlineEvents,
  type QuoteState,
  type InlineEvent,
  type ExternalLabel,
  type InlinePiece,
  type SyntaxPiece,
  isTextSyntaxPiece,
  syntaxPiece,
  protectedPieces,
} from "./quotes";
export { type InlinePiece, isTextSyntaxPiece, syntaxPiece } from "./quotes";

interface InlineOptions {
  readonly continuation?: LinkContinuation;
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
  nodes: readonly SyntaxRecord[],
  options?: Pick<InlineOptions, "quoteLinesEnd" | "continuation">,
) => WikitextNode[];

function pieceText(piece: InlinePiece): string | undefined {
  return "text" in piece ? piece.text : undefined;
}

/** 合并容器和同源子节点的区间。结果可跨越不可见内容，仅供整体定位。 */
export function enclosingOrigin(
  nodes: readonly WikitextNode[],
  own?: WikitextOrigin,
): WikitextOrigin | undefined {
  let sourceId = own?.sourceId;
  let start = own?.start ?? Number.POSITIVE_INFINITY;
  let end = own?.end ?? Number.NEGATIVE_INFINITY;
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
  if (own) return own.start === start && own.end === end ? own : { ...own, start, end };
  return sourceId !== undefined && start <= end ? { sourceId, start, end } : undefined;
}

function makeText(
  context: NormalizeContext,
  value: string,
  syntax: SyntaxRecord,
  range?: WikitextRange,
): WikitextNode {
  return {
    type: "text",
    id: "",
    value,
    ...nodeLocation(context, range ? { origin: { range, syntaxId: syntax.id } } : { syntax }),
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
  setQuote(state, "");
  const tail = nodeAt(text.slice(newline), newline);
  if (tail) {
    appendNode(state, tail);
  }
}

/** 追加来自源码的文本；区间由 `start` 与原始文本长度计算。 */
function appendSourceText(
  state: InlineState,
  raw: string,
  syntax: SyntaxRecord,
  start: number,
): void {
  appendTextByLine(state, raw, (segment, offset) => {
    const value = decodeText(segment);
    return value === ""
      ? undefined
      : makeText(state.context, value, syntax, [start + offset, start + offset + segment.length]);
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
  readonly syntax?: SyntaxRecord;
}

/** 引号状态机的元素帧：`emphasis` 对应 `''`，`strong` 对应 `'''`。 */
interface QuoteFrame {
  readonly kind: "quote";
  readonly optional?: boolean;
  readonly type: "emphasis" | "strong";
  readonly children: WikitextNode[];
}

type InlineFrame = HtmlFrame | QuoteFrame;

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
  readonly quoteLinesEndAfterBreak: boolean;
}

/**
 * 构造 inline 容器的子节点：含块级结构时回落到块级归一化，
 * 否则继续按行内规则处理。模板参数、ref 内容、文件说明共用这条路径。
 */
function containerChildren(
  state: InlineState,
  nodes: readonly SyntaxRecord[],
  blockOptions?: NormalizeBlockOptions,
): WikitextNode[] {
  if (needsBlockNormalization(nodes)) {
    return state.context.buildBlocks(nodes, nodes.at(-1)!.range[1], state.depth + 1, blockOptions);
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

function quoteNode(type: QuoteFrame["type"], children: WikitextNode[]): WikitextNode {
  const origin = enclosingOrigin(children);
  return {
    type,
    id: "",
    ...(origin ? { origin } : {}),
    children,
  };
}

function frameNode(state: InlineState, frame: InlineFrame, closingEnd?: number): WikitextNode {
  if (frame.kind === "quote") {
    return quoteNode(frame.type, frame.children);
  }
  // 配对元素覆盖闭标签。隐式闭合只到当前子树的末尾，重建的格式没有本地开标签。
  const own = frame.syntax && nodeLocation(state.context, { syntax: frame.syntax }).origin;
  const origin =
    own && closingEnd !== undefined
      ? { ...own, end: closingEnd }
      : enclosingOrigin(frame.children, own);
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

function closeTopFrame(state: InlineState, closingEnd?: number, optional = false): void {
  const frame = state.frames.pop()!;
  if (frame.kind === "quote" ? frame.optional || optional : !frame.syntax) {
    if (frame.children.length === 0) return;
    if (frame.kind === "html") state.context.countReconstructedFormat();
  }
  appendNode(state, frameNode(state, frame, closingEnd));
}

/** 关闭交错的显式标签或 wiki 格式。仅续开仍生效的格式，span 等普通元素留在前一段。 */
function closeFormat(
  state: InlineState,
  kind: "html" | "quote",
  name: string,
  closingEnd?: number,
  optional = false,
) {
  let index = state.frames.length - 1;
  for (; index >= 0; index--) {
    const frame = state.frames[index]!;
    if (frame.kind === kind && (frame.kind === "quote" ? frame.type : frame.tag) === name) break;
  }
  if (index < 0) return;
  const above = state.frames.slice(index + 1);
  while (state.frames.length - 1 > index) closeTopFrame(state);
  closeTopFrame(state, closingEnd, optional);
  for (const frame of above) {
    if (frame.kind === "quote") {
      state.frames.push({ kind: "quote", type: frame.type, children: [], optional: true });
    } else if (FORMATTING_TAGS.has(frame.tag)) {
      state.frames.push({
        kind: "html",
        tag: frame.tag,
        attributes: frame.attributes,
        children: [],
      });
    }
  }
}

function commonQuotes(left: QuoteState, right: QuoteState): QuoteState {
  if (left === right) return left;
  if (!left || left[0] !== right[0]) return "";
  return left[0] === "i" ? "i" : "b";
}

/** 切换到消歧后的嵌套顺序，保留公共外层。跨容器续开的格式只包裹实际内容。 */
function setQuote(state: InlineState, next: QuoteState, optional = false): void {
  if (state.quote === next) return;
  const common = commonQuotes(state.quote, next).length;
  for (let i = state.quote.length - 1; i >= common; i--) {
    closeFormat(
      state,
      "quote",
      state.quote[i] === "i" ? "emphasis" : "strong",
      undefined,
      optional,
    );
  }
  for (let i = common; i < next.length; i++) {
    state.frames.push({
      kind: "quote",
      type: next[i] === "i" ? "emphasis" : "strong",
      children: [],
      optional,
    });
  }
  state.quote = next;
}

/**
 * 外链始终只生成一个节点。若格式在标签中途结束，先在链接前闭合，再于标签内续开。
 * 正好在末尾结束时，整条链接可留在原格式内。标签内新开的格式同样可延续到后文。
 */
function appendExternal(state: InlineState, event: ExternalLabel) {
  const { events, syntax, label } = event;
  const initial = state.quote;
  let shared = initial;
  for (let i = 0; shared && i < events.length; i++) {
    const part = events[i]!;
    if (part.kind !== "quote") continue;
    if (i === events.length - 1 && shared.startsWith(part.state)) break;
    shared = commonQuotes(shared, part.state);
  }
  setQuote(state, shared, true);
  const inner: InlineState = { ...state, root: [], frames: [], banned: [] };
  setQuote(inner, initial, true);
  appendEvents(inner, events);
  while (inner.frames.length) closeTopFrame(inner);
  preserveEmptyLabel(state.context, label, inner.root);
  appendNode(state, externalLinkNode(state.context, syntax, inner.root));
  setQuote(state, inner.quote, true);
  appendSwitches(state, syntax);
}

function handleHtml(state: InlineState, syntax: SyntaxRecord): void {
  const tag = htmlTagName(syntax);
  const kind = classifyHtmlTag(tag);
  const closing = isClosingHtml(syntax);
  const selfClosing = isSelfClosingHtml(syntax);
  if (kind === "drop" || (closing && kind === "block")) return;
  const blocked = kind === "banned";
  if (state.banned.length || (blocked && closing)) {
    if (kind !== "unknown" && kind !== "block") {
      trackBannedTag(state.banned, tag, closing, selfClosing);
    }
    return;
  }
  if (blocked || kind === "void" || selfClosing) {
    appendNode(state, {
      type: "htmlElement",
      id: "",
      tag,
      attributes: syntaxAttributes(syntax),
      selfClosing: true,
      block: false,
      ...(blocked ? { blocked: true } : {}),
      children: [],
      ...nodeLocation(state.context, { syntax }),
    });
    if (blocked) trackBannedTag(state.banned, tag, false, selfClosing);
    return;
  }
  if (kind === "inline") {
    if (closing) {
      closeFormat(state, "html", tag, syntax.range[1]);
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

/** 防转换标记和跨外链的闭合格式可能不产生文字，保留空标签可避免补入页名或自动序号。 */
function preserveEmptyLabel(
  context: NormalizeContext,
  label: SyntaxRecord,
  children: WikitextNode[],
): void {
  if (
    !hasVisibleContent(children) &&
    (childOfType(label, "converter") ||
      (label.type === "ext-link-text" && childOfType(label, "quote")))
  ) {
    children.unshift(makeText(context, "", label));
  }
}

function linkNode(state: InlineState, syntax: SyntaxRecord): WikitextNode {
  const { context } = state;
  const targetNode = childOfType(syntax, "link-target");
  const textNode = childOfType(syntax, "link-text");
  const resume = syntax.props.resume;
  let continuation: LinkContinuation | undefined;
  if (typeof resume === "number" && targetNode) {
    continuation = {
      target: readLinkTarget(context, syntax, targetNode),
      formatting: [],
      quote: "",
    };
    (context.continuedLinks ??= new Map()).set(resume, continuation);
  } else if (syntax.type === "link-continuation") {
    continuation = context.continuedLinks?.get(syntax.range[0]);
    if (!continuation) return makeText(context, syntaxRaw(context, syntax), syntax);
    context.continuedLinks!.delete(syntax.range[0]);
  }
  const label = textNode
    ? state.inline(textNode.children, { quoteLinesEnd: false, continuation })
    : [];
  if (textNode && !continuation) preserveEmptyLabel(context, textNode, label);
  const partial = continuation !== undefined || syntax.props.labelEnd !== undefined;
  const { label: automatic, ...target } =
    continuation?.target ??
    readLinkTarget(
      context,
      syntax,
      targetNode ?? syntax,
      partial || label.some((node) => node.type !== "comment")
        ? undefined
        : textNode
          ? "empty"
          : "default",
    );
  if (automatic) label.unshift(makeText(context, automatic, targetNode ?? syntax));
  const trail = childOfType(syntax, "link-trail");
  if (trail) label.push(makeText(context, syntaxRaw(context, trail), trail));
  if (partial && !label.length && textNode) {
    label.push(makeText(context, "", textNode));
  }
  return {
    type: "link",
    id: "",
    kind: "internal",
    ...target,
    children: label,
    // 画廊中的普通页面只有目标可点击，整行及其说明由外层段落覆盖。
    ...nodeLocation(context, {
      syntax: syntax.type === "gallery-link" && targetNode ? targetNode : syntax,
    }),
  };
}

function externalLinkNode(
  context: NormalizeContext,
  syntax: SyntaxRecord,
  children: WikitextNode[],
): WikitextNode {
  const urlNode = childOfType(syntax, "ext-link-url");
  const target = syntaxTextDecoded(urlNode ?? syntax).trim();
  return {
    type: "link",
    id: "",
    kind: "external",
    target,
    children,
    ...nodeLocation(context, { syntax }),
  };
}

function freeExternalLinkNode(context: NormalizeContext, syntax: SyntaxRecord): WikitextNode {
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

function templateParameters(state: InlineState, syntax: SyntaxRecord): WikitextTemplateParameter[] {
  const { context } = state;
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
      name:
        typeof child.props.name === "string"
          ? child.props.name
          : child.props.dynamic
            ? fieldName(syntaxRaw(context, childOfType(child, "parameter-key")))
            : "",
      anonymous,
      ...(anonymous ? { index: anonymousIndex } : {}),
      children: value ? containerChildren(state, value.children) : [],
      ...nodeLocation(context, { syntax: child }),
    });
  }
  return parameters;
}

function templateNode(state: InlineState, syntax: SyntaxRecord): WikitextNode {
  const { context } = state;
  const name = titleName(context, syntax);
  return {
    type: "template",
    id: "",
    name,
    displayName: unqualifiedName(syntax, name),
    children: templateParameters(state, syntax),
    ...nodeLocation(context, { syntax }),
  };
}

function parserFunctionNode(state: InlineState, syntax: SyntaxRecord): WikitextNode {
  const { context } = state;
  const name = typeof syntax.props.name === "string" ? syntax.props.name : "";
  return {
    type: "parserFunction",
    id: "",
    name,
    children: templateParameters(state, syntax),
    ...nodeLocation(context, { syntax }),
  };
}

function argumentNode(state: InlineState, syntax: SyntaxRecord): WikitextNode {
  const { context } = state;
  const name = fieldName(syntaxRaw(context, childOfType(syntax, "arg-name")));
  const defaultValue = childOfType(syntax, "arg-default");
  return {
    type: "argument",
    id: "",
    name,
    children: defaultValue ? containerChildren(state, defaultValue.children) : [],
    ...nodeLocation(context, { syntax }),
  };
}

function fileNode(state: InlineState, syntax: SyntaxRecord): WikitextFile {
  const { context } = state;
  const data = readFileData(context, syntax, (nodes) =>
    state.inline(nodes).map(toPlainText).join("").trim(),
  );
  return {
    type: "file",
    id: "",
    name: data.name,
    ...(data.siteTitle ? { siteTitle: data.siteTitle } : {}),
    parameters: data.parameters,
    captionKind: data.captionKind,
    attributes: syntaxAttributes(syntax),
    children: containerChildren(state, data.captionNodes),
    ...nodeLocation(context, { syntax }),
  };
}

function referenceNode(state: InlineState, syntax: SyntaxRecord): WikitextReference {
  const { context } = state;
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
        ? containerChildren(state, tocChildren(context, inner), {
            paragraphMode: "inline",
            blockGapParagraphs: false,
          })
        : [],
    ...nodeLocation(context, { syntax }),
  };
}

function preSource(context: NormalizeContext, inner: SyntaxRecord): string {
  const read = (node: SyntaxRecord): string => {
    const pieces = node.type === "converter" && protectedPieces(context, node);
    if (!pieces) return syntaxRaw(context, node);
    return pieces.map((piece) => ("text" in piece ? piece.text : read(piece.syntax))).join("");
  };
  return inner.children
    .map(read)
    .join("")
    .replace(/<nowiki>([\s\S]*?)<\/nowiki>/giu, "$1");
}

function extensionNode(state: InlineState, syntax: SyntaxRecord, name: string): WikitextNode {
  const { context } = state;
  const inner = childOfType(syntax, "ext-inner");
  const raw = name === "pre" && inner ? preSource(context, inner) : syntaxRaw(context, inner);
  const children: WikitextNode[] = [];
  if (name === "references" && inner) {
    for (const child of inner.children) {
      if (child.type === "ext" && child.props.name === "ref") {
        children.push(referenceNode(state, child));
      }
    }
  }
  if (name === "gallery" && inner) {
    for (const item of inner.children) {
      if (item.type === "gallery-image") children.push(fileNode(state, item));
      if (item.type === "gallery-link") {
        // 非文件页保留站内链接和图注。两者是兄弟节点，图注里的链接不会嵌进另一个锚点。
        const link = linkNode(state, item);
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

function unknownNode(context: NormalizeContext, syntax: SyntaxRecord): WikitextNode {
  return {
    type: "unknown",
    id: "",
    parserType: syntax.type,
    value: syntaxRaw(context, syntax),
    block: false,
    ...nodeLocation(context, { syntax }),
  };
}

function inlineConversion(state: InlineState, syntax: SyntaxRecord): WikitextNode | undefined {
  const { context } = state;
  switch (syntax.type) {
    case "include":
    case "noinclude":
      // 页面视图隐藏 includeonly 整个 token；noinclude/onlyinclude 的标签不进入正文。
      return undefined;
    case "link":
    case "link-continuation":
      return linkNode(state, syntax);
    case "ext-link":
      return externalLinkNode(context, syntax, []);
    case "free-ext-link":
      return freeExternalLinkNode(context, syntax);
    case "template":
      return templateNode(state, syntax);
    case "magic-word":
      return parserFunctionNode(state, syntax);
    case "arg":
      return argumentNode(state, syntax);
    case "file":
      return fileNode(state, syntax);
    case "ext": {
      const name = htmlTagName(syntax);
      if (name === "ref") {
        return referenceNode(state, syntax);
      }
      return extensionNode(state, syntax, name);
    }
    case "magic-link": {
      const value = syntaxTextDecoded(syntax);
      return value ? makeText(context, value, syntax) : undefined;
    }
    case "category": {
      const target = titleName(context, syntax);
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
    if (piece.text) appendSourceText(state, piece.text, syntax, piece.start);
    return;
  }
  if (syntax.type === "html") return handleHtml(state, syntax);
  if (syntax.type === "link-label") {
    for (const child of state.inline(syntax.children, { quoteLinesEnd: false }))
      appendNode(state, child);
    const end = syntax.range[1];
    if (state.context.literalLinkEnds?.has(end)) appendSourceText(state, "]]", syntax, end - 2);
    return;
  }
  const node = inlineConversion(state, syntax);
  if (node) appendNode(state, node);
  appendSwitches(state, syntax);
}

function appendSwitches(state: InlineState, syntax: SyntaxRecord) {
  // 目标中的开关不属于链接标签、文件说明或分类排序键，但仍参与全页目录决策。
  const target = switchTarget(syntax);
  if (!target) return;
  for (const part of target.children) {
    if (part.type === "double-underscore") appendSyntaxPiece(state, syntaxPiece(part));
  }
}

function appendEvents(state: InlineState, events: readonly InlineEvent[]) {
  const { quoteLinesEnd, quoteLinesEndAfterBreak } = state;
  for (const piece of events) {
    if (piece.kind === "quote" || piece.kind === "external") {
      if (state.banned.length) continue;
      if (piece.kind === "quote") setQuote(state, piece.state, piece.optional);
      else appendExternal(state, piece);
      continue;
    }
    if (piece.kind === "generated") {
      // 生成文本没有可定位的源码区间。
      appendGeneratedText(state, piece.text);
      continue;
    }
    if (piece.kind === "node") {
      const endsQuote = piece.node.type === "lineBreak" && quoteLinesEnd;
      if (endsQuote && !quoteLinesEndAfterBreak) {
        setQuote(state, "");
      }
      appendNode(state, piece.node);
      // `<br>` 同样是换行，引号状态是否在此结束与文本换行遵循同一选项。
      if (endsQuote && quoteLinesEndAfterBreak) {
        setQuote(state, "");
      }
      continue;
    }
    appendSyntaxPiece(state, piece);
  }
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
  const { continuation, formatting = continuation?.formatting } = options;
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
    quoteLinesEndAfterBreak,
    root: [],
    frames: formatting?.map((format) => ({ ...format, kind: "html", children: [] })) ?? [],
    banned: [],
    quote: "",
  };

  if (continuation) setQuote(state, continuation.quote, true);
  appendEvents(state, inlineEvents(context, pieces, quoteLinesEnd, state.quote));
  if (continuation) continuation.quote = state.quote;
  setQuote(state, "");
  if (formatting) rememberParagraphFormats(formatting, state.frames);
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
        (piece.syntax.type === "double-underscore" && !context.explicitTocs.has(piece.syntax)))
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
  nodes: readonly SyntaxRecord[],
  options: InlineOptions,
): WikitextNode[] {
  return normalizeInlinePieces(context, nodes.map(syntaxPiece), options);
}
