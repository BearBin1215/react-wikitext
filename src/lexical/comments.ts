/** 完整注释可以跨输出片段。语义名称保留残缺标记，展开时未闭合注释只延伸到当前片段末尾。 */
export function stripComments(
  value: string | readonly string[],
  unclosed: "keep" | "remove" = "remove",
): string {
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
      if (unclosed === "keep") return result + text.slice(open);
      if (typeof value === "string") return result;
      while (boundary < open + 4) boundary += value[part++]!.length;
      cursor = boundary;
    }
    open = text.indexOf("<!--", cursor);
  }
  return result + text.slice(cursor);
}
