import type { WikitextSyntaxNode } from "../ast/model";
import { RAW_TEXT_BLOCK_TAGS } from "../shared/html-tags";
import { classifyHtmlTag, htmlTagName, isClosingHtml, isSelfClosingHtml } from "./html";
import { needsBlockNormalization } from "./block-policy";

interface HtmlBoundary {
  readonly index: number;
  readonly kind: "explicit" | "implicit" | "unclosed";
}

/** 查找可隐式闭合的元素；嵌套列表、定义列表和表格分别构成独立作用域。 */
function impliedEnd(stack: readonly string[], next: string): number {
  for (let index = stack.length - 1; index >= 0; index--) {
    const tag = stack[index]!;
    if (next === "li") {
      if (tag === "li") {
        return index;
      }
      if (tag === "ul" || tag === "ol") {
        return -1;
      }
    } else if (next === "dt" || next === "dd") {
      if (tag === "dt" || tag === "dd") {
        return index;
      }
      if (tag === "dl") {
        return -1;
      }
    } else if (next === "td" || next === "th") {
      if (tag === "td" || tag === "th") {
        return index;
      }
      if (tag === "tr") {
        return -1;
      }
    } else if (next === "tr") {
      if (tag === "tr" || tag === "td" || tag === "th") {
        return index;
      }
    }
    if (tag === "table" || tag === "td" || tag === "th" || tag === "caption") {
      return -1;
    }
  }
  return -1;
}

function paragraphEnd(stack: readonly string[]): number {
  for (let index = stack.length - 1; index >= 0; index--) {
    const tag = stack[index]!;
    if (tag === "p") {
      return index;
    }
    if (tag === "table" || tag === "td" || tag === "th" || tag === "caption") {
      return -1;
    }
  }
  return -1;
}

/**
 * 在扁平 HTML token 中查找块级元素的结束边界。显式闭合退回最近同名元素，
 * 可省略的结束标签在后续兄弟开标签处结束；不改变源码语法树或生成虚构 token。
 */
export function findHtmlBoundary(
  nodes: readonly WikitextSyntaxNode[],
  index: number,
  limit: number,
): HtmlBoundary {
  const stack = [htmlTagName(nodes[index]!)];
  let cursor = index + 1;
  for (; cursor < nodes.length; cursor++) {
    const candidate = nodes[cursor]!;
    if (candidate.range[0] >= limit) {
      break;
    }
    if (candidate.type === "text") {
      continue;
    }
    const tag = htmlTagName(candidate);
    const kind = classifyHtmlTag(tag);
    const current = stack[stack.length - 1]!;
    // 禁止标签与原文容器内不应用隐式闭合，防止内容提前逃出受控容器。
    const opaque = classifyHtmlTag(current) === "banned" || RAW_TEXT_BLOCK_TAGS.has(current);
    if (opaque && (candidate.type !== "html" || tag !== current)) {
      continue;
    }
    if (candidate.type === "html" && isClosingHtml(candidate)) {
      const match = stack.lastIndexOf(tag);
      if (match === 0) {
        return { index: cursor, kind: "explicit" };
      }
      if (match > 0) {
        stack.length = match;
      }
      continue;
    }
    // pre 等扩展与 wiki 块结构也会结束段落；引用列表留给准备阶段按实际内容分段。
    const closesParagraph =
      candidate.type === "html"
        ? kind === "block" || tag === "hr"
        : tag !== "references" && needsBlockNormalization([candidate]);
    if (!opaque && closesParagraph) {
      const paragraph = paragraphEnd(stack);
      if (paragraph === 0) {
        return { index: cursor, kind: "implicit" };
      }
      if (paragraph > 0) {
        stack.length = paragraph;
      }
    }
    if (candidate.type !== "html") {
      continue;
    }
    if (!opaque && kind === "block") {
      // 行开标签同时结束当前单元格与行，因此需要依次关闭作用域内的元素。
      for (let match = impliedEnd(stack, tag); match >= 0; match = impliedEnd(stack, tag)) {
        if (match === 0) {
          return { index: cursor, kind: "implicit" };
        }
        stack.length = match;
      }
    }
    if (kind !== "void" && kind !== "drop" && !isSelfClosingHtml(candidate)) {
      stack.push(tag);
    }
  }
  return { index: cursor, kind: "unclosed" };
}
