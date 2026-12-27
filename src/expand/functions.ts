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

/** `#len` 和填充宽度按码点计数，源码位置与输出预算按 UTF-16 码元计数。 */
export function codePointLength(input: string): number {
  let length = 0;
  for (let offset = 0; offset < input.length;) {
    offset += input.codePointAt(offset)! > 0xffff ? 2 : 1;
    length++;
  }
  return length;
}

/** `#sub` 按码点截取。起点或长度为负时从末尾计数，省略长度或传 0 时取到结尾。 */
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

/** `#replace` 将空查找串视为一个空格，负数 limit 表示不限次数。 */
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

/** `#iferror` 根据可见的 error 类判断失败，因此错误标记须写入正文。 */
export function errorOutput(message: string, maxLength: number): string | undefined {
  const open = '<strong class="error">';
  const close = "</strong>";
  let length = open.length + message.length + close.length;
  if (length > maxLength) return undefined;
  // escapeText 仅替换这四种字符，按各自实体长度补足差额。
  const special = /[&<>\u00a0]/gu;
  while (special.test(message)) {
    const character = message[special.lastIndex - 1];
    length += character === "&" ? 4 : character === "\u00a0" ? 5 : 3;
    if (length > maxLength) return undefined;
  }
  return open + escapeText(message) + close;
}

export function isErrorOutput(text: string): boolean {
  return /<(?:strong|span|p|div)\s+(?:[^\s>]+\s+)*?class="\s*(?:[^"\s>]+\s+)*?error(?:\s[^">]*)?"/u.test(
    text,
  );
}

/** 未配对的代理码元返回 null，超出剩余额度返回 undefined。即使过长也优先报告编码错误。 */
export function urlEncode(input: string, maxLength: number): string | null | undefined {
  if (/[\ud800-\udfff]/u.test(input)) return null;
  let length = input.length;
  if (length > maxLength) return undefined;
  // 一个 UTF-8 字节编码成三个 ASCII 字符。补充平面字符已在原长度里占两个码元。
  const encoded = /[^A-Za-z0-9_.!~*'()-]/gu;
  while (encoded.test(input)) {
    const last = input.charCodeAt(encoded.lastIndex - 1);
    length += last < 0x80 ? 2 : last < 0x800 ? 5 : last >= 0xdc00 && last <= 0xdfff ? 10 : 8;
    if (length > maxLength) return undefined;
  }
  return encodeURIComponent(input);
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
 * 构造 `#tag` 的 wikitext 输出；标签名非法时返回 null，超出剩余额度返回 undefined。
 * 内容与属性值都按 wikitext 处理，之后仍会经过正常解析与清洗。
 */
export function tagOutput(
  name: string,
  content: string,
  attributes: ReadonlyArray<{ readonly name: string; readonly value: string }>,
  maxLength: number,
): string | null | undefined {
  const tag = name.trim();
  if (!TAG_NAME.test(tag)) return null;
  let length = tag.length * 2 + content.length + 5;
  if (length > maxLength) return undefined;
  const valid: Array<{ name: string; value: string }> = [];
  for (const attribute of attributes) {
    const key = attribute.name.trim();
    if (!TAG_ATTRIBUTE.test(key)) continue;
    const { value } = attribute;
    length += key.length + value.length + 4;
    if (length > maxLength) return undefined;
    for (let i = value.indexOf('"'); i >= 0; i = value.indexOf('"', i + 1)) {
      length += 5;
      if (length > maxLength) return undefined;
    }
    valid.push({ name: key, value });
  }
  let rendered = "";
  for (const { name: key, value } of valid)
    rendered += ` ${key}="${value.replace(/"/gu, "&quot;")}"`;
  return `<${tag}${rendered}>${content}</${tag}>`;
}
