import type { WikitextSyntaxNode, WikitextSyntaxRoot } from "../ast/model";

/** 内容保持原文、不参与模板展开的扩展标签。 */
const RAW_EXTENSION_NAMES = new Set([
  "nowiki",
  "pre",
  "math",
  "syntaxhighlight",
  "source",
  "gallery",
  "imagemagick",
  "imagemap",
  "templatedata",
  "templatestyles",
  "chem",
  "score",
  "timeline",
  "mapframe",
  "graph",
]);

export function findChild(
  node: WikitextSyntaxNode | WikitextSyntaxRoot,
  type: string,
): WikitextSyntaxNode | undefined {
  return node.children.find((child) => child.type === type);
}

function isCallNode(node: WikitextSyntaxNode): boolean {
  return node.type === "template" || node.type === "magic-word" || node.type === "arg";
}

export function isRawExtension(name: string): boolean {
  return RAW_EXTENSION_NAMES.has(name.toLowerCase());
}

export function isRawNode(node: WikitextSyntaxNode): boolean {
  return (
    node.type === "ext" && typeof node.props.name === "string" && isRawExtension(node.props.name)
  );
}

/**
 * 按源码顺序迭代当前作用域的调用与受保护标签，其余内容直接从原文复制。
 * 普通标记的嵌套深度不能跨模板累加到 JavaScript 调用栈。调用的子树由求值器按需读取。
 */
export function* evaluationNodes(
  node: WikitextSyntaxNode | WikitextSyntaxRoot,
): IterableIterator<WikitextSyntaxNode> {
  const stack = [{ children: node.children, index: 0 }];
  while (stack.length) {
    const current = stack.at(-1)!;
    const child = current.children[current.index++];
    if (!child) {
      stack.pop();
    } else if (isCallNode(child) || isRawNode(child)) {
      yield child;
    } else if (child.type !== "comment" && child.children.length) {
      stack.push({ children: child.children, index: 0 });
    }
  }
}

export function needsEvaluation(node: WikitextSyntaxNode): boolean {
  return node.children.length > 0 && !evaluationNodes(node).next().done;
}
