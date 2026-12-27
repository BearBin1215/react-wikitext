/** 判断值是否为非数组对象；用于跨模块的结构校验。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断值是否为字符串数组。 */
export function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  // for...of 也会访问稀疏数组中的空位，防止扫描时收到 undefined。
  for (const entry of value) if (typeof entry !== "string") return false;
  return true;
}
