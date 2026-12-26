import type { WikitextNode, SyntaxRecord } from "../ast/model";
import type { NormalizeBlockBuilder, NormalizeContext } from "./context";
import { assertBlockDepth, nodeLocation } from "./context";
import { RAW_TEXT_BLOCK_TAGS } from "../shared/html-tags";
import { classifyHtmlTag, htmlTagName, isSelfClosingHtml } from "./html";
import { findHtmlBoundary } from "./html-pairing";
import { needsBlockNormalization } from "./block-policy";
import { allowsIndentPre, hasPreformattedLine } from "./preformatted";
import { normalizeInlinePieces, syntaxPiece, trimInlinePieces, type InlinePiece } from "./inline";
import { syntaxAttributes } from "./fields";
import { decodeRawText } from "./text";

/** 这些容器允许在开闭标签行之间生成段落与缩进预格式化。 */
const PARAGRAPH_CONTAINERS = new Set(["div", "center", "blockquote", "td", "th"]);
const LIST_ITEMS = new Set(["li", "dt", "dd"]);
const OPTIONAL_END_TAGS = new Set(["p", "li", "dt", "dd", "tr", "td", "th"]);

interface HtmlBlockResult {
  readonly node: WikitextNode;
  readonly endOffset: number;
  /** 是否找到显式或隐式闭合边界；自闭合与 void 标签视为已闭合。 */
  readonly closed: boolean;
}

function piecesWithin(
  nodes: readonly SyntaxRecord[],
  source: string,
  limit: number,
): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  for (const node of nodes) {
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

function terminalHtmlWhitespace(
  context: NormalizeContext,
  start: number,
  end: number,
  preserveSpaces: boolean,
): WikitextNode[] {
  let newlineStart = -1;
  let spaces = "";
  for (let i = end - 1; i >= start; i--) {
    const char = context.source[i];
    if (char === " " || char === "\t") continue;
    if (char !== "\n") break;
    if (preserveSpaces && newlineStart === -1) spaces = context.source.slice(i + 1, end);
    newlineStart = i;
  }
  if (newlineStart === -1) return [];
  return [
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
}

function appendContainerWhitespace(
  children: readonly WikitextNode[],
  whitespace: readonly WikitextNode[],
): WikitextNode[] {
  if (whitespace.length === 0) return [...children];
  const last = children.at(-1);
  if (last?.type !== "paragraph") return [...children, ...whitespace];

  const tailOrigin = whitespace.at(-1)?.origin;
  return [
    ...children.slice(0, -1),
    {
      ...last,
      children: [...last.children, ...whitespace],
      ...(last.origin && tailOrigin?.sourceId === last.origin.sourceId
        ? { origin: { ...last.origin, end: tailOrigin.end } }
        : {}),
    },
  ];
}

/** 直接子项全是配对的块级标签时，没有需要按行分段的正文，只遍历本层开标签。 */
function blockChildren(
  context: NormalizeContext,
  nodes: readonly SyntaxRecord[],
  start: number,
  end: number,
): number[] | undefined {
  if (start === end) return undefined;
  const children: number[] = [];
  for (let i = start; i < end;) {
    const open = nodes[i]!;
    const pair = context.htmlBoundaries.get(open);
    if (!pair || pair.kind !== "explicit" || classifyHtmlTag(htmlTagName(open)) !== "block")
      return undefined;
    const close = i + pair.distance;
    if (close >= end) return undefined;
    children.push(i);
    i = close + 1;
  }
  return children;
}

/** 从 `index` 处的开标签开始配对并归一化；`limit` 限定当前容器或列表行的源码上界。 */
export function normalizeHtmlBlock(
  context: NormalizeContext,
  nodes: readonly SyntaxRecord[],
  index: number,
  depth: number,
  buildBlocks: NormalizeBlockBuilder,
  limit: number,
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
      closed,
    };
  }

  const blocks =
    kind === "block" && tag !== "p" && !RAW_TEXT_BLOCK_TAGS.has(tag)
      ? blockChildren(context, nodes, index + 1, end)
      : undefined;
  const inner = blocks ? [] : nodes.slice(index + 1, end);
  const blockContent = !!blocks || needsBlockNormalization(inner);
  if (
    PARAGRAPH_CONTAINERS.has(tag) &&
    tag !== "td" &&
    tag !== "th" &&
    tag !== "blockquote" &&
    !closed &&
    !blockContent &&
    !(allowsIndentPre(tag) && hasPreformattedLine(context, inner, contentLimit))
  ) {
    const children = normalizeInlinePieces(
      context,
      trimInlinePieces(context, piecesWithin(inner, source, contentLimit)),
    );
    return {
      node: {
        type: "htmlElement",
        id: "",
        tag,
        attributes: syntaxAttributes(open),
        selfClosing,
        block: true,
        children: appendContainerWhitespace(
          children,
          terminalHtmlWhitespace(context, open.range[1], contentLimit, false),
        ),
        ...nodeLocation(context, { syntax: open }),
      },
      endOffset,
      closed,
    };
  }

  // 调用方只会在 `isBlockHtmlStart` 成立后进入本函数，因此这里是块级、禁止或 void 标签。
  let children: WikitextNode[];
  if (blocks) {
    assertBlockDepth(context, depth + 1);
    const build: NormalizeBlockBuilder =
      tag === "blockquote"
        ? (group, max, level, options) =>
            buildBlocks(group, max, level, { disablePreformatted: true, ...options })
        : buildBlocks;
    children = [];
    for (const child of blocks) {
      children.push(normalizeHtmlBlock(context, nodes, child, depth + 1, build, contentLimit).node);
    }
  } else if (RAW_TEXT_BLOCK_TAGS.has(tag)) {
    const start = open.range[1];
    const raw = decodeRawText(source.slice(start, contentLimit));
    children = [
      {
        type: "text",
        id: "",
        value: raw,
        ...nodeLocation(context, { origin: { syntaxId: open.id, range: [start, contentLimit] } }),
      },
    ];
  } else if (tag === "p") {
    // 段落的块级边界已在配对时结束；引用列表是否有输出由准备阶段决定。
    children = normalizeInlinePieces(
      context,
      trimInlinePieces(context, piecesWithin(inner, source, contentLimit)),
      { depth: depth + 1, limit: contentLimit },
    );
  } else if (PARAGRAPH_CONTAINERS.has(tag) || (LIST_ITEMS.has(tag) && blockContent)) {
    // 标签所在行属于散落文字；blockquote 会为它们补段落，其他容器直接输出。
    children = buildBlocks(inner, contentLimit, depth + 1, {
      ...(tag === "blockquote" ? { disablePreformatted: true } : {}),
      ...(LIST_ITEMS.has(tag) ? { paragraphMode: "listItem" } : {}),
      blockGapParagraphs: tag === "blockquote",
      ...(closed ? { htmlClosingBoundary: contentLimit } : {}),
      htmlBoundary: {
        open: open.range[0],
        ...(closed ? { close: contentLimit } : {}),
      },
    });
  } else if (kind === "block") {
    // 列表等容器抑制普通分段；内部块级结构仍可能改变后续行的分段状态。
    children = blockContent
      ? buildBlocks(inner, contentLimit, depth + 1, {
          blockGapParagraphs: false,
          ...(closed ? { htmlClosingBoundary: contentLimit } : {}),
        })
      : normalizeInlinePieces(
          context,
          trimInlinePieces(context, piecesWithin(inner, source, contentLimit)),
        );
  } else {
    children = [];
  }

  if (kind === "block" && tag !== "pre") {
    children = appendContainerWhitespace(
      children,
      terminalHtmlWhitespace(context, open.range[1], contentLimit, closed),
    );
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
      ...nodeLocation(context, { syntax: open }),
    },
    endOffset,
    closed,
  };
}
