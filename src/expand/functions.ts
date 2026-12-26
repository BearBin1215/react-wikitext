import { escapeText } from "entities";

/** `#titleparts`：按 `/` 切分并取指定区段；`first` 为 1 基，负数从末尾计数。 */
export function titleParts(input: string, count: number, first: number): string {
  const parts = input.split("/");
  const start = first < 0 ? Math.max(0, parts.length + first) : Math.max(0, first - 1);
  if (count === 0) {
    return parts.slice(start).join("/");
  }
  const end = count < 0 ? Math.max(start, parts.length + count) : start + count;
  return parts.slice(start, end).join("/");
}

/**
 * 按 Unicode 码点计数。
 *
 * 源码 offset 与编辑器定位仍然按 UTF-16 表示；`#len` 等站点函数使用码点，
 * 两者不能混为一谈。
 * @param input 待计数文本。
 */
export function codePointLength(input: string): number {
  let length = 0;
  for (let offset = 0; offset < input.length;) {
    offset += input.codePointAt(offset)! > 0xffff ? 2 : 1;
    length++;
  }
  return length;
}

/**
 * `#sub`：按 Unicode 码点截取。
 *
 * - 省略长度或显式长度 `0` 时取到结尾；
 * - 负长度从结果末尾缩短；
 * - 负起点从末尾计数，越界按站点实现钳制。
 * @param input 原始文本。
 * @param start 起点，负数从末尾计数。
 * @param length 长度；`undefined` 或 `0` 表示取到结尾。
 */
export function substring(input: string, start: number, length?: number): string {
  const characters = Array.from(input);
  const total = characters.length;
  const from = start < 0 ? Math.max(0, total + start) : start;
  if (from >= total) {
    return "";
  }
  if (length === undefined || length === 0) {
    return characters.slice(from).join("");
  }
  if (length < 0) {
    const end = Math.max(from, total + length);
    return characters.slice(from, end).join("");
  }
  return characters.slice(from, from + length).join("");
}

/** 按码点填充，先核对完整轮次与末尾前缀占用的 UTF-16 额度。超限时返回 undefined。 */
export function pad(
  input: string,
  length: number,
  padding: string,
  side: "left" | "right",
  maxLength: number,
): string | undefined {
  if (input.length > maxLength) return undefined;
  if (!padding || length <= 0) return input;
  if (length > maxLength) return undefined;
  const missing = length - codePointLength(input);
  if (missing <= 0) return input;

  const width = codePointLength(padding);
  const repeats = Math.floor(missing / width);
  let end = 0;
  for (let rest = missing % width; rest > 0; rest--) {
    end += padding.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  if (input.length + padding.length * repeats + end > maxLength) return undefined;
  const paddingValue = padding.repeat(repeats) + padding.slice(0, end);
  return side === "left" ? `${paddingValue}${input}` : `${input}${paddingValue}`;
}

/**
 * `#replace`：按完整字符序列替换。
 *
 * 空查找串按 MediaWiki 规则等价于单个空格；`limit` 为负数表示不限制次数。
 * @param input 原始文本。
 * @param search 查找串。
 * @param replacement 替换串。
 * @param limit 最多替换次数；负数表示不限制。
 * @param maxLength 剩余 UTF-16 额度。超限时返回 undefined。
 */
export function replaceText(
  input: string,
  search: string,
  replacement: string,
  limit: number,
  maxLength: number,
): string | undefined {
  const needle = search === "" ? " " : search;
  const delta = replacement.length - needle.length;
  const maxCount = limit < 0 ? input.length : limit;
  // 增长时可在首次超限处停止。缩短时须允许后续匹配把长度降回额度内。
  let length = input.length;
  let count = 0;
  let cursor = 0;
  while (count < maxCount) {
    const found = input.indexOf(needle, cursor);
    if (found < 0) break;
    length += delta;
    if (delta >= 0 && length > maxLength) return undefined;
    cursor = found + needle.length;
    count++;
  }
  if (length > maxLength) return undefined;
  if (count === 0) return input;

  let result = "";
  cursor = 0;
  for (let index = 0; index < count; index++) {
    const found = input.indexOf(needle, cursor);
    result += input.slice(cursor, found) + replacement;
    cursor = found + needle.length;
  }
  return result + input.slice(cursor);
}

/**
 * 站点风格的错误输出。
 *
 * `#iferror` 按错误标记判断可见输出，因此错误必须表现为带 `error` 类的元素，
 * 而不是仅存在于库诊断中。
 * @param message 错误说明。
 */
export function errorOutput(message: string): string {
  return `<strong class="error">${escapeText(message)}</strong>`;
}

/** 判断可见输出是否带站点错误标记；`#iferror` 只依据可见输出。 */
export function isErrorOutput(text: string): boolean {
  return /<(?:strong|span|p|div)\s+(?:[^\s>]+\s+)*?class="\s*(?:[^"\s>]+\s+)*?error(?:\s[^">]*)?"/u.test(
    text,
  );
}

/** `#urlencode` 按标准进行百分号编码，未配对的代理码元无法编码。 */
export function urlEncode(input: string): string | undefined {
  try {
    return encodeURIComponent(input);
  } catch {
    return undefined;
  }
}

/** `#urldecode`：非法序列保留原文。 */
export function urlDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

const TAG_NAME = /^[A-Za-z][A-Za-z0-9]*$/u;
const TAG_ATTRIBUTE = /^[A-Za-z][A-Za-z0-9-]*$/u;

/**
 * 构造 `#tag` 的 wikitext 输出；标签名非法时返回 undefined。
 * 内容与属性值都按 wikitext 处理，之后仍会经过正常解析与清洗。
 */
export function tagOutput(
  name: string,
  content: string,
  attributes: ReadonlyArray<{ readonly name: string; readonly value: string }>,
): string | undefined {
  const tag = name.trim();
  if (!TAG_NAME.test(tag)) {
    return undefined;
  }
  const rendered = attributes
    .map((attribute) => ({ name: attribute.name.trim(), value: attribute.value }))
    .filter((attribute) => TAG_ATTRIBUTE.test(attribute.name))
    .map((attribute) => ` ${attribute.name}="${attribute.value.replace(/"/gu, "&quot;")}"`);
  return `<${tag}${rendered.join("")}>${content}</${tag}>`;
}
