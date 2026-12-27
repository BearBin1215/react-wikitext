import { assignSemanticIds } from "../ast/ids";
import type { WikitextRoot } from "../ast/model";
import { enableQueryCache } from "../ast/nodeIndex";
import type { WikitextSourceGraph } from "../core/source/types";
import { validateSemanticTree } from "../ast/validate";

/** 校验插件处理后的语义工作树，重新分配树内唯一的 ID，再启用查询缓存。 */
export function validateWorkingAst(
  tree: unknown,
  graph: WikitextSourceGraph,
): asserts tree is WikitextRoot {
  validateSemanticTree(tree, graph, "working");
  assignSemanticIds(tree);
  enableQueryCache(tree);
}
