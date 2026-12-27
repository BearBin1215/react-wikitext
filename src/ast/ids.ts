import { WikitextParseError } from "../core/errors";
import type { ResolvedParseLimits } from "../core/limits";
import { isWikitextParentNode, type WikitextNode, type WikitextRoot } from "./model";

interface MutableIdNode {
  id: string;
}

/** 按先序为解析出的语义树编号，并检查这次解析的节点和深度上限。 */
export function assignSemanticIds(
  root: WikitextRoot,
  limits: Pick<ResolvedParseLimits, "maxSemanticNodes" | "maxDepth">,
): void {
  let count = 0;
  const stack = [{ nodes: [root] as readonly WikitextNode[], index: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.index === frame.nodes.length) {
      stack.pop();
      continue;
    }
    if (count >= limits.maxSemanticNodes)
      throw new WikitextParseError(
        "SOURCE_TOO_COMPLEX",
        "Semantic node count exceeds the limit of " + limits.maxSemanticNodes + ".",
      );
    if (stack.length - 1 > limits.maxDepth)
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
