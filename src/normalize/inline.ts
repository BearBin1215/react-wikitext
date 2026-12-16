import type {
  WikitextAttribute,
  WikitextNode,
  WikitextOrigin,
  WikitextReference,
  WikitextSyntaxNode,
  WikitextTemplateParameter,
} from "../ast/model";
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
  parseFileData,
  splitTarget,
  syntaxAttributes,
  syntaxRaw,
  syntaxText,
  syntaxTextDecoded,
} from "./fields";
import { needsBlockNormalization } from "./block-policy";
import { decodeLinkTarget } from "../shared/url";
import { isBlankAscii, trimEndAscii, trimStartAscii } from "../shared/whitespace";
import { poemChildren } from "./poem";
import { decodeRawText, decodeText } from "./text";

/**
 * 行内片段：来自源码语法节点（可附带从源码截取的文本）、归一化生成的文本，
 * 或现成的语义节点（例如块级规则产生的 `lineBreak`）。
 * 附带文本时必须给出 `start`，否则区间的起止会对不上；生成片段不允许伪造位置。
 */
export type InlinePiece =
  | {
      readonly kind: "syntax";
      readonly syntax: WikitextSyntaxNode;
      /** 从 `syntax` 的源码中截取或改写的文本。 */
      readonly text: string;
      /** `text` 在源码中的起点。 */
      readonly start: number;
    }
  | { readonly kind: "syntax"; readonly syntax: WikitextSyntaxNode }
  | { readonly kind: "generated"; readonly text: string }
  | { readonly kind: "node"; readonly node: WikitextNode };

interface InlineOptions {
  /** 去掉首个文本片段的前缀，例如 `caption=`。 */
  readonly trimStart?: number;
  /** 当前容器在块级树中的深度；容器内的块级回落从这里继续递增。 */
  readonly depth?: number;
  /** 当前容器内容的源码上界。 */
  readonly limit?: number;
  /**
   * 引号状态是否在换行（含 `<br>`）处结束，默认 `true`。
   * 内部链接标签的文本传 `false`，因为 MediaWiki 只在标签内解析引号格式。
   */
  readonly quoteLinesEnd?: boolean;
  /** 诗内先输出换行元素，再结束当前引号格式。 */
  readonly quoteLinesEndAfterBreak?: boolean;
}

type InlineBuilder = (
  nodes: readonly WikitextSyntaxNode[],
  options?: Pick<InlineOptions, "trimStart" | "quoteLinesEnd" | "quoteLinesEndAfterBreak">,
) => WikitextNode[];

/** 读取片段文本；只有整段语法节点没有文本时返回 undefined。 */
function pieceText(piece: InlinePiece): string | undefined {
  return "text" in piece ? piece.text : undefined;
}

/** 是否为附带源码文本的语法片段；区别于整节点语法片段与生成文本。 */
export function isTextSyntaxPiece(
  piece: InlinePiece,
): piece is Extract<InlinePiece, { readonly kind: "syntax"; readonly text: string }> {
  return piece.kind === "syntax" && "text" in piece;
}

export function piecesFromNodes(
  nodes: readonly WikitextSyntaxNode[],
  options: { textForTextNodes?: boolean } = {},
): InlinePiece[] {
  return nodes.map((node) =>
    options.textForTextNodes && node.type === "text"
      ? { kind: "syntax", syntax: node, text: syntaxText(node), start: node.range[0] }
      : { kind: "syntax", syntax: node },
  );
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
  context: NormalizeContext,
  builder: InlineState,
  raw: string,
  syntax: WikitextSyntaxNode,
  start: number,
): void {
  appendTextByLine(builder, raw, (segment, offset) => {
    const value = decodeText(segment);
    return value === ""
      ? undefined
      : makeText(context, value, syntax, {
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
}

/** 去掉源码节点列表开头的字符前缀；用于 `caption=` 一类键前缀。 */
function trimSyntaxStart(
  nodes: readonly WikitextSyntaxNode[],
  trimStart: number,
): readonly WikitextSyntaxNode[] {
  let remaining = trimStart;
  const result: WikitextSyntaxNode[] = [];
  for (const node of nodes) {
    if (remaining <= 0 || node.type !== "text") {
      result.push(node);
      continue;
    }
    const text = typeof node.props.data === "string" ? node.props.data : "";
    if (remaining >= text.length) {
      remaining -= text.length;
      continue;
    }
    result.push({
      ...node,
      range: [node.range[0] + remaining, node.range[1]],
      props: { ...node.props, data: text.slice(remaining) },
    });
    remaining = 0;
  }
  return result;
}

/**
 * 构造 inline 容器的子节点：含块级结构时回落到块级归一化，
 * 否则继续按行内规则处理。模板参数、ref 内容、文件说明共用这条路径。
 */
function containerChildren(
  context: NormalizeContext,
  state: InlineState,
  nodes: readonly WikitextSyntaxNode[],
  { trimStart = 0, ...blockOptions }: NormalizeBlockOptions & { trimStart?: number } = {},
): WikitextNode[] {
  if (needsBlockNormalization(nodes)) {
    const prepared = trimStart > 0 ? trimSyntaxStart(nodes, trimStart) : nodes;
    const limit = prepared[prepared.length - 1]?.range[1] ?? state.limit;
    return context.buildBlocks(prepared, limit, state.depth + 1, blockOptions);
  }
  return state.inline(nodes, { trimStart });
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

function handleQuote(state: InlineState, syntax: WikitextSyntaxNode): void {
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
  appendNode(state, {
    type: "unknown",
    id: "",
    parserType: "html",
    value: state.context.source.slice(syntax.range[0], syntax.range[1]),
    block: false,
    ...nodeLocation(state.context, { syntax }),
  });
}

function isEmptyLabel(nodes: readonly WikitextNode[]): boolean {
  return nodes.every((node) => node.type === "text" && node.value === "");
}

/** MediaWiki 的 pipe trick：`[[Page (context)|]]` 显示 Page，命名空间不进入标签。 */
function pipeTrickLabel(target: string): string | undefined {
  if (target.includes("#")) {
    return undefined;
  }
  const text = target.startsWith(":") ? target.slice(1) : target;
  const colon = text.indexOf(":");
  const page = text.slice(colon >= 0 ? colon + 1 : 0);
  const match = /^(.*?)(?:[ \t]+\([^()]*\)|[ \t]+（[^（）]*）|,[ \t][^,]*)$/u.exec(page);
  const label = match?.[1]?.trim();
  return label ? label : undefined;
}

function linkNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextNode {
  const targetNode = childOfType(syntax, "link-target");
  const target = syntaxTextDecoded(targetNode ?? syntax).trim();
  const textNode = childOfType(syntax, "link-text");
  // MediaWiki 对标签文本整体执行 doQuotes，引号状态不在标签内的换行处结束。
  const rawLabel = textNode ? state.inline(textNode.children, { quoteLinesEnd: false }) : undefined;
  let label: WikitextNode[];
  if (rawLabel && !isEmptyLabel(rawLabel)) {
    label = rawLabel;
  } else {
    // 只解码自动生成的标签，保留目标与来源。孤立的百分号不影响其余转义。
    const decoded = target.replace(/(?:%[\da-f]{2})+/giu, decodeLinkTarget);
    const labelText = (textNode && pipeTrickLabel(decoded)) ?? decoded.replace(/^:/u, "");
    label = labelText ? [makeText(context, labelText, targetNode ?? syntax)] : [];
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
    children: textNode ? state.inline(textNode.children) : [],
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
    displayName: name.replace(/^(?:Template|File|Image|Category|Module):/iu, ""),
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
): WikitextNode {
  const data = parseFileData(context, syntax);
  const captionNodes = containerChildren(context, state, data.captionNodes, {
    trimStart: data.captionPrefixLength,
  });
  return {
    type: "file",
    id: "",
    name: data.name,
    parameters: data.parameters,
    captionKind: data.captionKind,
    attributes: syntaxAttributes(syntax),
    children: captionNodes,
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

function stripPairedNowikiTags(source: string): string {
  return source.replace(/<nowiki>([\s\S]*?)<\/nowiki>/giu, "$1");
}

function extensionNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
  name: string,
): WikitextNode {
  const inner = childOfType(syntax, "ext-inner");
  const raw = syntaxRaw(context, inner);
  const children: WikitextNode[] = [];
  if (name === "references" && inner) {
    for (const child of inner.children) {
      if (child.type === "ext" && child.props.name === "ref") {
        children.push(referenceNode(context, child, state));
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
    raw: decodeRawText(name === "pre" ? stripPairedNowikiTags(raw) : raw),
    children,
    ...nodeLocation(context, { syntax }),
  };
}

function unknownNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  parserType: string,
): WikitextNode {
  return {
    type: "unknown",
    id: "",
    parserType,
    value: context.source.slice(syntax.range[0], syntax.range[1]),
    block: false,
    ...nodeLocation(context, { syntax }),
  };
}

function symbolNode(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
): WikitextNode | undefined {
  switch (syntax.type) {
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
      return undefined;
  }
}

function inlineConversion(
  context: NormalizeContext,
  syntax: WikitextSyntaxNode,
  state: InlineState,
): WikitextNode | undefined {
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
    case "category":
    case "double-underscore":
    case "comment":
      return symbolNode(context, syntax);
    case "text":
      return makeText(context, decodeText(syntaxText(syntax)), syntax, {
        start: syntax.range[0],
        end: syntax.range[1],
      });
    default:
      return unknownNode(context, syntax, syntax.type);
  }
}

export function normalizeInlinePieces(
  context: NormalizeContext,
  pieces: readonly InlinePiece[],
  options: Pick<InlineOptions, "depth" | "limit" | "quoteLinesEnd" | "quoteLinesEndAfterBreak"> & {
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
    const syntax = piece.syntax;
    if (state.banned.length > 0 && syntax.type !== "html") {
      continue;
    }
    if (isTextSyntaxPiece(piece)) {
      appendSourceText(context, state, piece.text, syntax, piece.start);
      continue;
    }
    if (syntax.type === "quote") {
      handleQuote(state, syntax);
      continue;
    }
    if (syntax.type === "html") {
      handleHtml(state, syntax);
      continue;
    }
    const node = inlineConversion(context, syntax, state);
    if (node) {
      appendNode(state, node);
    }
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

function applyTrimStart(pieces: readonly InlinePiece[], trimStart: number): InlinePiece[] {
  if (!trimStart) {
    return [...pieces];
  }
  let remaining = trimStart;
  const result: InlinePiece[] = [];
  for (const piece of pieces) {
    const text = pieceText(piece);
    if (text === undefined) {
      result.push(piece);
      continue;
    }
    if (remaining <= 0) {
      result.push(piece);
      continue;
    }
    const length = text.length;
    if (remaining >= length) {
      remaining -= length;
      continue;
    }
    if (isTextSyntaxPiece(piece)) {
      result.push({ ...piece, text: text.slice(remaining), start: piece.start + remaining });
    } else if (piece.kind === "generated") {
      result.push({ ...piece, text: text.slice(remaining) });
    }
    remaining = 0;
  }
  return result;
}

/** 行内语法节点入口；`depth/limit` 用于容器内的块级回落。 */
export function normalizeInlineSyntax(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  options: InlineOptions,
): WikitextNode[] {
  const pieces = applyTrimStart(
    piecesFromNodes(nodes, { textForTextNodes: true }),
    options.trimStart ?? 0,
  );
  return normalizeInlinePieces(context, pieces, options);
}
