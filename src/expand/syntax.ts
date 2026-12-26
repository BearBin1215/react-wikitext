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

/** 完整注释可以跨输出片段。未闭合注释只延伸到所在片段末尾，不能吞掉调用方的后文。 */
export function stripComments(value: string | readonly string[]): string {
  const text = typeof value === "string" ? value : value.join("");
  let open = text.indexOf("<!--");
  if (open < 0) return text;
  const lastClose = text.lastIndexOf("-->");
  let cursor = 0;
  let result = "";
  let part = 0;
  let boundary = 0;
  while (open >= 0) {
    result += text.slice(cursor, open);
    if (lastClose >= open + 4) {
      cursor = text.indexOf("-->", open + 4) + 3;
    } else {
      if (typeof value === "string") return result;
      while (boundary < open + 4) boundary += value[part++]!.length;
      cursor = boundary;
    }
    open = text.indexOf("<!--", cursor);
  }
  return result + text.slice(cursor);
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
