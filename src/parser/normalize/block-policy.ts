import type { SyntaxRecord } from "../../syntax/model";
import { BLOCK_EXT_TAGS, classifyHtmlTag, htmlTagName } from "./html";

const BLOCK_NODE_TYPES: ReadonlySet<string> = new Set([
  "heading",
  "hr",
  "table",
  "list",
  "dd",
  "redirect",
]);

/**
 * 该语法节点是否必须按块级归一化：块级结构、块级扩展、块级或禁止的 HTML。
 */
export function isBlockLevelNode(node: SyntaxRecord): boolean {
  if (BLOCK_NODE_TYPES.has(node.type)) {
    return true;
  }
  if (node.type === "ext") {
    return BLOCK_EXT_TAGS.has(htmlTagName(node));
  }
  if (node.type === "html") {
    const kind = classifyHtmlTag(htmlTagName(node));
    return kind === "block" || kind === "banned";
  }
  return false;
}

/** 子节点中是否存在需要块级归一化的结构。 */
export function needsBlockNormalization(
  nodes: readonly SyntaxRecord[],
  start = 0,
  end = nodes.length,
): boolean {
  for (let index = start; index < end; index++) {
    if (isBlockLevelNode(nodes[index]!)) return true;
  }
  return false;
}
