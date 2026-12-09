import type { WikitextNode, WikitextSyntaxNode } from "../ast/model";
import type { NormalizeBlockBuilder, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import { RAW_TEXT_BLOCK_TAGS } from "../shared/html-tags";
import { classifyHtmlTag, htmlTagName, isClosingHtml, isSelfClosingHtml } from "./html";
import { needsBlockNormalization } from "./block-policy";
import { allowsIndentPre, hasPreformattedLine } from "./preformatted";
import {
  normalizeInlinePieces,
  piecesFromNodes,
  trimInlinePieces,
  type InlinePiece,
} from "./inline";
import { syntaxAttributes } from "./fields";
import { decodeRawText } from "./text";

/** 这些容器允许在开闭标签行之间生成段落与缩进预格式化。 */
const PARAGRAPH_CONTAINERS = new Set(["div", "center", "blockquote", "td", "th"]);

interface HtmlBlockResult {
  readonly node: WikitextNode;
  readonly endOffset: number;
  /** 是否找到配对闭合；自闭合与 void 标签视为已闭合。 */
  readonly closed: boolean;
}

function piecesWithin(
  nodes: readonly WikitextSyntaxNode[],
  source: string,
  limit: number,
): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  for (const node of nodes) {
    if (node.type !== "text") {
      pieces.push(...piecesFromNodes([node]));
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

/** 从 `index` 处的开标签开始配对并归一化；`limit` 限定当前容器或列表行的源码上界。 */
export function normalizeHtmlBlock(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  index: number,
  depth: number,
  buildBlocks: NormalizeBlockBuilder,
  limit: number,
): HtmlBlockResult {
  const open = nodes[index]!;
  const tag = htmlTagName(open);
  const kind = classifyHtmlTag(tag);
  const source = context.source;
  const inner: WikitextSyntaxNode[] = [];
  let close: WikitextSyntaxNode | undefined;

  if (!isSelfClosingHtml(open) && kind !== "void") {
    let depthCount = 1;
    for (let cursor = index + 1; cursor < nodes.length; cursor++) {
      const candidate = nodes[cursor]!;
      if (candidate.range[0] >= limit) {
        break;
      }
      if (candidate.type === "html" && htmlTagName(candidate) === tag) {
        if (isClosingHtml(candidate)) {
          depthCount--;
          if (depthCount === 0) {
            close = candidate;
            break;
          }
        } else if (!isSelfClosingHtml(candidate)) {
          depthCount++;
        }
      }
      inner.push(candidate);
    }
  }

  const endOffset = close
    ? close.range[1]
    : inner.length > 0
      ? Math.min(inner[inner.length - 1]!.range[1], limit)
      : open.range[1];
  const contentLimit = close ? close.range[0] : endOffset;

  const closed = close !== undefined || isSelfClosingHtml(open) || kind === "void";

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

  const blockContent = needsBlockNormalization(inner);
  const preformattedContent =
    allowsIndentPre(tag) && hasPreformattedLine(context, inner, contentLimit);
  if (PARAGRAPH_CONTAINERS.has(tag) && !close && !blockContent && !preformattedContent) {
    return {
      node: {
        type: "htmlElement",
        id: "",
        tag,
        attributes: syntaxAttributes(open),
        selfClosing: isSelfClosingHtml(open),
        block: true,
        children: normalizeInlinePieces(
          context,
          trimInlinePieces(piecesWithin(inner, source, contentLimit)),
        ),
        ...nodeLocation(context, { syntax: open }),
      },
      endOffset,
      closed,
    };
  }

  // 调用方只会在 `isBlockHtmlStart` 成立后进入本函数，因此这里是块级、禁止或 void 标签。
  let children: WikitextNode[];
  if (RAW_TEXT_BLOCK_TAGS.has(tag)) {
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
  } else if (PARAGRAPH_CONTAINERS.has(tag)) {
    // 标签所在行属于散落文字；blockquote 会为它们补段落，其他容器直接输出。
    children = buildBlocks(inner, contentLimit, depth + 1, {
      ...(tag === "blockquote" ? { disablePreformatted: true } : {}),
      blockGapParagraphs: tag === "blockquote",
      htmlBoundary: {
        open: open.range[0],
        ...(close ? { close: close.range[0] } : {}),
      },
    });
  } else if (kind === "block") {
    // p、列表等容器抑制普通分段；内部块级结构仍可能改变后续行的分段状态。
    children =
      blockContent || preformattedContent
        ? buildBlocks(inner, contentLimit, depth + 1, { blockGapParagraphs: false })
        : normalizeInlinePieces(
            context,
            trimInlinePieces(piecesWithin(inner, source, contentLimit)),
          );
  } else {
    children = [];
  }

  return {
    node: {
      type: "htmlElement",
      id: "",
      tag,
      attributes: syntaxAttributes(open),
      selfClosing: isSelfClosingHtml(open),
      block: true,
      children,
      ...nodeLocation(context, { syntax: open }),
    },
    endOffset,
    closed,
  };
}
