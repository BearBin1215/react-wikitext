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

const COMMENT_PATTERN = /<!--[\s\S]*?-->/gu;
// 自闭合标签在自身的 /> 处结束，不能吞掉到下一个同名闭合标签之间的嵌入标记。
const PROTECTED_PATTERN = new RegExp(
  `${COMMENT_PATTERN.source}|<(${[...RAW_EXTENSION_NAMES].join("|")})(?=[\\s/>])[^>]*?(?:/>|>[\\s\\S]*?</\\1\\s*>)`,
  "giu",
);

export function stripComments(text: string): string {
  return text.replace(COMMENT_PATTERN, "");
}

/** 嵌入过滤先于语法编译，按源码顺序扫描注释和原文扩展标签。 */
export function scanProtectedRegions(text: string): Array<readonly [number, number]> {
  return Array.from(text.matchAll(PROTECTED_PATTERN), (match) => [
    match.index,
    match.index + match[0].length,
  ]);
}

export function findChild(
  node: WikitextSyntaxNode | WikitextSyntaxRoot,
  type: string,
): WikitextSyntaxNode | undefined {
  return node.children.find((child) => child.type === type);
}

export function isCallNode(node: WikitextSyntaxNode): boolean {
  return node.type === "template" || node.type === "magic-word" || node.type === "arg";
}

export function isRawExtension(name: string): boolean {
  return RAW_EXTENSION_NAMES.has(name.toLowerCase());
}
