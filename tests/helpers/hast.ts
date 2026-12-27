import type { Element, Root, RootContent } from "hast";

/** 按文档顺序遍历测试树，包含根节点，独立于库的预算检查。 */
export function hastNodes(root: Root): (Root | RootContent)[] {
  const nodes: (Root | RootContent)[] = [];
  function visit(node: Root | RootContent): void {
    nodes.push(node);
    if (node.type === "root" || node.type === "element") node.children.forEach(visit);
  }
  visit(root);
  return nodes;
}

export function findElements(root: Root, tagName?: string): Element[] {
  return hastNodes(root).filter(
    (node): node is Element =>
      node.type === "element" && (tagName === undefined || node.tagName === tagName),
  );
}
