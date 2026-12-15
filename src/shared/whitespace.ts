/**
 * 与 MediaWiki 一致的空白判定：PHP 的 `trim()` 默认只裁剪 ASCII 空白，
 * U+3000、U+00A0 等 Unicode 空白在标题、列表项、表格单元格与段落边缘必须保留。
 */
// oxlint-disable-next-line no-control-regex -- 与 PHP trim() 的默认字符集一致。
const ASCII_BLANK_START = /^[\u0000\t\n\v\f\r ]+/u;
// oxlint-disable-next-line no-control-regex -- 与 PHP trim() 的默认字符集一致。
const ASCII_BLANK_END = /[\u0000\t\n\v\f\r ]+$/u;

/** 去掉开头的 ASCII 空白。 */
export function trimStartAscii(text: string): string {
  return text.replace(ASCII_BLANK_START, "");
}

/** 去掉结尾的 ASCII 空白。 */
export function trimEndAscii(text: string): string {
  return text.replace(ASCII_BLANK_END, "");
}

export function trimAscii(text: string): string {
  return trimEndAscii(trimStartAscii(text));
}

/** 只含 ASCII 空白（或为空）时为真。 */
export function isBlankAscii(text: string): boolean {
  return trimStartAscii(text) === "";
}
