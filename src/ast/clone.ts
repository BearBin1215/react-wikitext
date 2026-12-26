import { WikitextError } from "./errors";
import { isRecord } from "../shared/guards";

/** 语法树不允许共享节点，序列化前同时核对记录的语法预算。 */
export function descendantsFirst(roots: readonly object[], syntaxLimit?: number): object[] {
  const nodes = new Set(roots);
  for (const node of nodes) {
    if (!isRecord(node) || !Array.isArray(node.children)) continue;
    if (syntaxLimit !== undefined && nodes.size + node.children.length > syntaxLimit) {
      throw new WikitextError("INVALID_DOCUMENT", "Syntax tree exceeds its recorded node limit.");
    }
    for (const child of node.children) {
      if (syntaxLimit !== undefined && nodes.has(child)) {
        throw new WikitextError("INVALID_DOCUMENT", "Syntax tree contains a repeated node.");
      }
      nodes.add(child);
    }
  }
  // oxlint-disable-next-line unicorn/no-array-reverse -- ES2022 尚无 toReversed，操作副本。
  return Array.from(nodes).reverse();
}

/**
 * 深树超出原生克隆的调用栈时，先让 structuredClone 访问子节点，再访问父节点。
 * 同一次克隆会复用已经复制的对象，既不递归整条祖先链，也保留插件数据中的共享引用。
 */
export function cloneTreeData<T>(
  value: T,
  roots: readonly object[],
  syntaxOrder?: readonly object[],
): T {
  try {
    return syntaxOrder ? structuredClone({ syntaxOrder, value }).value : structuredClone(value);
  } catch (error) {
    if (!isRecord(error) || error.name !== "RangeError") throw error;
    return structuredClone({ syntaxOrder, order: descendantsFirst(roots), value }).value;
  }
}
