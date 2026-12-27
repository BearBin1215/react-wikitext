import type { WikitextNode } from "../../ast/model";
import type { SyntaxRecord } from "../../syntax/model";
import type { NormalizeBlockOptions, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import { RAW_TEXT_BLOCK_TAGS } from "../../core/html";
import { classifyHtmlTag, htmlTagName, isSelfClosingHtml } from "./html";
import { findHtmlBoundary } from "./html-pairing";
import { needsBlockNormalization } from "./block-policy";
import { allowsIndentPre, hasPreformattedLine } from "./preformatted";
import { normalizeInlinePieces, syntaxPiece, trimInlinePieces, type InlinePiece } from "./inline";
import { syntaxAttributes } from "./fields";
import { decodeRawText } from "./text";

/** 这些容器允许在开闭标签行之间生成段落与缩进预格式化。 */
const PARAGRAPH_CONTAINERS = new Set(["div", "center", "blockquote", "td", "th"]);
const OPTIONAL_END_TAGS = new Set(["p", "li", "dt", "dd", "tr", "td", "th"]);

/** 同组语法节点中的块容器共享行索引，子范围仅填充自己的 children。 */
export interface BlockRange {
  readonly start: number;
  readonly end: number;
  readonly limit: number;
  readonly depth: number;
  readonly options: NormalizeBlockOptions;
  readonly children: WikitextNode[];
  /** HTML 开标签的终点，用于处理容器末尾空白。 */
  readonly contentStart?: number;
}

interface HtmlBlockResult {
  readonly nextIndex: number;
  readonly node: WikitextNode;
  readonly endOffset: number;
  /** 是否找到显式或隐式闭合边界；自闭合与 void 标签视为已闭合。 */
  readonly closed: boolean;
}

function piecesWithin(
  nodes: readonly SyntaxRecord[],
  source: string,
  first: number,
  last: number,
  limit: number,
): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  for (let index = first; index < last; index++) {
    const node = nodes[index]!;
    if (node.type !== "text") {
      pieces.push(syntaxPiece(node));
      continue;
    }
    const end = Math.min(node.range[1], limit);
    if (end > node.range[0]) {
      pieces.push({
        kind: "syntax",
        syntax: node,
        text: source.slice(node.range[0], end),
        start: node.range[0],
      });
    }
  }
  return pieces;
}

export function appendContainerWhitespace(
  children: WikitextNode[],
  context: NormalizeContext,
  start: number,
  end: number,
  preserveSpaces: boolean,
): void {
  const last = children.at(-1);
  // 多层未闭合容器可共用同一个终点，末尾空白只属于最内层。
  if (last?.type === "htmlElement" && last.block && last.origin?.end === end) return;
  let newlineStart = -1;
  let spaces = "";
  for (let i = end - 1; i >= start; i--) {
    const char = context.source[i];
    if (char === " " || char === "\t") continue;
    if (char !== "\n") break;
    if (preserveSpaces && newlineStart === -1) spaces = context.source.slice(i + 1, end);
    newlineStart = i;
  }
  if (newlineStart === -1) return;
  const whitespace: WikitextNode[] = [
    {
      type: "text",
      id: "",
      value: "\n",
      ...nodeLocation(context, { origin: { range: [newlineStart, newlineStart + 1] } }),
    },
    ...(spaces
      ? [
          {
            type: "text" as const,
            id: "",
            value: spaces,
            ...nodeLocation(context, {
              origin: { range: [end - spaces.length, end] },
            }),
          },
        ]
      : []),
  ];
  if (last?.type !== "paragraph") {
    children.push(...whitespace);
    return;
  }
  const tailOrigin = whitespace.at(-1)?.origin;
  children[children.length - 1] = {
    ...last,
    children: [...last.children, ...whitespace],
    ...(last.origin && tailOrigin?.sourceId === last.origin.sourceId
      ? { origin: { ...last.origin, end: tailOrigin.end } }
      : {}),
  };
}

/** 从 `index` 处的开标签开始配对并归一化；`limit` 限定当前容器或列表行的源码上界。 */
export function normalizeHtmlBlock(
  context: NormalizeContext,
  nodes: readonly SyntaxRecord[],
  index: number,
  depth: number,
  limit: number,
  pending?: BlockRange[],
  parentClosingBoundary?: number,
): HtmlBlockResult {
  const open = nodes[index]!;
  const tag = htmlTagName(open);
  const kind = classifyHtmlTag(tag);
  const selfClosing = isSelfClosingHtml(open);
  const source = context.source;
  let end = index + 1;
  let close: SyntaxRecord | undefined;
  let implicitEnd: number | undefined;

  if (!selfClosing && kind !== "void") {
    const boundary = findHtmlBoundary(context.htmlBoundaries, nodes, index, limit);
    end = boundary.index;
    if (boundary.kind === "implicit") {
      implicitEnd = nodes[boundary.index]!.range[0];
    } else if (boundary.kind === "explicit") {
      close = nodes[boundary.index]!;
    }
  }
  if (!selfClosing && !close && implicitEnd === undefined && OPTIONAL_END_TAGS.has(tag)) {
    implicitEnd = parentClosingBoundary;
  }

  const endOffset =
    implicitEnd ??
    (close
      ? close.range[1]
      : end > index + 1
        ? Math.min(nodes[end - 1]!.range[1], limit)
        : open.range[1]);
  const nextIndex = close ? end + 1 : end;
  const contentLimit = close ? close.range[0] : endOffset;

  const closed = close !== undefined || implicitEnd !== undefined || selfClosing || kind === "void";

  if (kind === "banned") {
    return {
      node: {
        type: "htmlElement",
        id: "",
        tag,
        attributes: syntaxAttributes(open),
        selfClosing: false,
        block: true,
        blocked: true,
        children: [],
        ...nodeLocation(context, { syntax: open }),
      },
      endOffset,
      nextIndex,
      closed,
    };
  }

  const start = index + 1;
  const blockContent = needsBlockNormalization(nodes, start, end);
  // 未闭合的 div 和 center 只有遇到块级内容或缩进预格式化行时才分段。
  const inlineContainer =
    allowsIndentPre(tag) &&
    !closed &&
    !blockContent &&
    !hasPreformattedLine(context, nodes.slice(start, end), contentLimit);
  const paragraphs = PARAGRAPH_CONTAINERS.has(tag) && !inlineContainer;
  let children: WikitextNode[];
  if (RAW_TEXT_BLOCK_TAGS.has(tag)) {
    const from = open.range[1];
    const raw = decodeRawText(source.slice(from, contentLimit));
    children = [
      {
        type: "text",
        id: "",
        value: raw,
        ...nodeLocation(context, { origin: { syntaxId: open.id, range: [from, contentLimit] } }),
      },
    ];
  } else if (kind === "block" && tag !== "p" && (paragraphs || blockContent)) {
    const options: NormalizeBlockOptions = {
      ...(tag === "blockquote" ? { disablePreformatted: true } : {}),
      ...(!paragraphs ? { paragraphMode: "inline" } : {}),
      blockGapParagraphs: tag === "blockquote",
      htmlBoundary: { open: open.range[0], ...(closed ? { close: contentLimit } : {}) },
    };
    if (pending) {
      children = [];
      pending.push({
        start,
        end,
        depth: depth + 1,
        limit: contentLimit,
        options,
        children,
        contentStart: open.range[1],
      });
    } else {
      // 诗歌的行处理需要立即取得完整内容。其内部仍使用共用范围的块级构建器。
      children = context.buildBlocks(nodes.slice(start, end), contentLimit, depth + 1, options);
      appendContainerWhitespace(children, context, open.range[1], contentLimit, closed);
    }
  } else if (kind === "block") {
    children = normalizeInlinePieces(
      context,
      trimInlinePieces(context, piecesWithin(nodes, source, start, end, contentLimit)),
      { depth: depth + 1, limit: contentLimit },
    );
    appendContainerWhitespace(children, context, open.range[1], contentLimit, closed);
  } else {
    children = [];
  }

  return {
    node: {
      type: "htmlElement",
      id: "",
      tag,
      attributes: syntaxAttributes(open),
      selfClosing,
      block: true,
      children,
      ...nodeLocation(context, {
        origin: { syntaxId: open.id, range: [open.range[0], endOffset] },
      }),
    },
    endOffset,
    nextIndex,
    closed,
  };
}
