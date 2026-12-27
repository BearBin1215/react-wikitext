import { decodeHTMLStrict, escapeText } from "entities";

/** 标题按站点规则解码并移除片段。无效标题原样返回，第 25 段包含余下的所有斜线。 */
export function titleParts(
  input: string,
  count: number,
  first: number,
  normalize?: (value: string) => string | undefined,
): string {
  let title = input;
  if (normalize) {
    const page = normalize(decodeHTMLStrict(input).split("#", 1)[0]!.normalize());
    if (page === undefined) return input;
    title = page;
  }
  if (!count && (first === 0 || first === 1)) return title;
  const parts = title.split("/", 24);
  if (parts.length === 24) {
    let offset = 0;
    for (const part of parts) offset += part.length + 1;
    if (offset <= title.length) parts.push(title.slice(offset));
  }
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
export function urlEncode(
  input: string,
  maxLength: number,
  mode?: string,
): string | null | undefined {
  if (/[\ud800-\udfff]/u.test(input)) return null;
  let length = input.length;
  if (length > maxLength) return undefined;
  // 一个 UTF-8 字节编码成三个 ASCII 字符。补充平面字符已在原长度里占两个码元。
  const encoded =
    mode === undefined
      ? /[^A-Za-z0-9_.!~*'()-]+/gu
      : mode === "WIKI"
        ? /[^A-Za-z0-9_.!~$()*,/:;@ -]+/gu
        : mode === "PATH"
          ? /[^A-Za-z0-9_.~-]+/gu
          : /[^A-Za-z0-9_. -]+/gu;
  let run;
  while ((run = encoded.exec(input))) {
    for (let i = run.index; i < encoded.lastIndex;) {
      const point = input.codePointAt(i)!;
      length += point < 0x80 ? 2 : point < 0x800 ? 5 : point < 0x10000 ? 8 : 10;
      if (length > maxLength) return undefined;
      i += point < 0x10000 ? 1 : 2;
    }
  }
  if (mode === undefined) return encodeURIComponent(input);
  // 按连续区间编码，避免为每个非 ASCII 字符分配中间串。仅补转义该模式下不保留的标点。
  const value = input.replace(encoded, (part) =>
    encodeURIComponent(part).replace(
      /[!'()*~]/gu,
      (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
    ),
  );
  return mode === "PATH" ? value : value.replaceAll(" ", mode === "WIKI" ? "_" : "+");
}

/** `#urldecode`：非法序列保留原文。 */
export function urlDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

/** 求值器已校验标签名与属性名。先计入引号转义后的长度，额度足够才拼接 wikitext。 */
export function tagOutput(
  tag: string,
  content: string,
  attributes: ReadonlyArray<{ readonly name: string; readonly value: string }>,
  maxLength: number,
): string | undefined {
  let length = tag.length * 2 + content.length + 5;
  if (length > maxLength) return undefined;
  for (const { name: key, value } of attributes) {
    length += key.length + value.length + 4;
    if (length > maxLength) return undefined;
    for (let i = value.indexOf('"'); i >= 0; i = value.indexOf('"', i + 1)) {
      length += 5;
      if (length > maxLength) return undefined;
    }
  }
  let rendered = "";
  for (const { name: key, value } of attributes)
    rendered += ` ${key}="${value.replace(/"/gu, "&quot;")}"`;
  return `<${tag}${rendered}>${content}</${tag}>`;
}
