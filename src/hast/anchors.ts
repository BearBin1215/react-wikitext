import { trimEndAscii, trimStartAscii } from "../shared/whitespace";

/** MediaWiki 标题片段使用的空白；制表符留到各编码模式分别处理。 */
const SECTION_SPACES = /[ \u00A0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu;

function sectionName(text: string): string {
  const trimmed = trimEndAscii(trimStartAscii(text.replace(/[ _]+/gu, " ")));
  const normalized = trimmed
    .replace(/[\u200E\u200F\u202A-\u202E]/gu, "")
    .replace(SECTION_SPACES, " ")
    .replace(/ +$/u, "");
  // MediaWiki 按 Unicode 字符截断，不拆开代理对。
  return Array.from(normalized).slice(0, 1024).join("");
}

/** legacy 锚点按 UTF-8 字节转义。 */
function legacyId(text: string): string {
  let result = "";
  for (const byte of new TextEncoder().encode(text.replace(/ /gu, "_"))) {
    const character = String.fromCharCode(byte);
    result += /[A-Za-z0-9_.:-]/u.test(character)
      ? character
      : `.${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return result;
}

/** MediaWiki 默认的 HTML5 主锚点及 legacy 备用锚点。 */
export function headingAnchors(text: string): { id: string; fallback?: string } {
  const name = sectionName(text);
  const id = name.replace(/[\t\n\f\r ]/gu, "_");
  const fallback = legacyId(name);
  return { id, ...(fallback === id ? {} : { fallback }) };
}

/** href 中的 `%HH` 需要保护，避免浏览器把标题中的字面百分号当成 URL 编码。 */
export function fragmentHref(id: string): string {
  return `#${id.replace(/%([A-Fa-f0-9]{2})/gu, "%25$1")}`;
}
