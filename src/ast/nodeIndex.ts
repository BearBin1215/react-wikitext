import { isWikitextParentNode, type WikitextRoot, type WikitextNode } from "./model";

interface QueryCache {
  nodes?: readonly WikitextNode[];
  byId?: Map<string, WikitextNode>;
}

const caches = new WeakMap<WikitextRoot, QueryCache>();

/**
 * 仅为已完成编号或从快照恢复的树启用缓存。插件的工作树及其替换树在此之前
 * 都可就地修改，不能复用上一次查询的节点列表或编号索引。
 */
export function enableQueryCache(root: WikitextRoot): void {
  caches.set(root, {});
}

/** 按先序展开语义树。 */
export function flattenNodes(root: WikitextRoot): readonly WikitextNode[] {
  const cache = caches.get(root);
  if (cache?.nodes) return cache.nodes;
  // 工作树尚未校验，避免在查询时沿环重复访问。最终校验会拒绝环和共享节点。
  const seen = cache ? undefined : new Set<WikitextNode>();
  const result: WikitextNode[] = [];
  const stack: WikitextNode[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (seen?.has(node)) continue;
    seen?.add(node);
    result.push(node);
    if (isWikitextParentNode(node)) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
    }
  }
  if (cache) cache.nodes = result;
  return result;
}

/** 视图与按 ID 查询共用稳定语义树的索引，未经发布的树每次重新读取。 */
export function getNodeIndex(root: WikitextRoot): ReadonlyMap<string, WikitextNode> {
  const cache = caches.get(root);
  if (cache?.byId) return cache.byId;
  const index = new Map<string, WikitextNode>();
  for (const node of flattenNodes(root)) index.set(node.id, node);
  if (cache) cache.byId = index;
  return index;
}

/** 按 id 查找语义节点。 */
export function findNodeById(root: WikitextRoot, id: string): WikitextNode | undefined {
  if (!caches.has(root)) return flattenNodes(root).find((node) => node.id === id);
  return getNodeIndex(root).get(id);
}
