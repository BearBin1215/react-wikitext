import { cloneTreeData } from "../core/clone";
import { WikitextParseError } from "../core/errors";
import type { ResolvedParseLimits } from "../core/limits";
import { isWikitextParentNode, type WikitextNode, type WikitextRoot } from "./model";

interface MutableIdNode {
  id: string;
}

/**
 * 为语义树重新分配先序编号，保证插件复制、插入节点后仍唯一。
 * 编辑后的 id 只在一份快照内有效，不承诺跨解析稳定。
 */
export function assignSemanticIds(
  root: WikitextRoot,
  limits?: Pick<ResolvedParseLimits, "maxSemanticNodes" | "maxDepth">,
): void {
  let count = 0;
  const stack = [{ nodes: [root] as readonly WikitextNode[], index: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.index === frame.nodes.length) {
      stack.pop();
      continue;
    }
    if (limits && count >= limits.maxSemanticNodes)
      throw new WikitextParseError(
        "SOURCE_TOO_COMPLEX",
        "Semantic node count exceeds the limit of " + limits.maxSemanticNodes + ".",
      );
    if (limits && stack.length - 1 > limits.maxDepth)
      throw new WikitextParseError(
        "SOURCE_TOO_COMPLEX",
        "Semantic nesting depth exceeds the limit of " + limits.maxDepth + ".",
      );
    const node = frame.nodes[frame.index++]!;
    (node as MutableIdNode).id = (count++).toString(36);
    if (isWikitextParentNode(node) && node.children.length)
      stack.push({ nodes: node.children, index: 0 });
  }
}

/** 深拷贝语义树，用于在插件处理前隔离原始快照。 */
export function cloneSemanticTree(root: WikitextRoot): WikitextRoot {
  return cloneTreeData(root, [root]);
}
