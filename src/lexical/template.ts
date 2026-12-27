import { stripComments } from "./comments";

/** 参数名遵循 PHP trim 的默认字符集。换页符、全角和不换行空格均属于名称。 */
export function trimParameterName(text: string, side: "start" | "end" | "both" = "both"): string {
  const space = " \t\n\r\v\0";
  let start = 0;
  let end = text.length;
  if (side !== "end") while (start < end && space.includes(text[start]!)) start++;
  if (side !== "start") while (end > start && space.includes(text[end - 1]!)) end--;
  return text.slice(start, end);
}

/** 具名参数和参数引用只移除完整注释，不解码实体。 */
export function fieldName(raw: string): string {
  return trimParameterName(stripComments(raw, "keep"));
}
