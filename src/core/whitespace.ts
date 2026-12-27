// 正文与参数值裁掉换页符，参数名按 PHP trim 的规则保留它。两者都保留全角与不换行空格。
const ASCII_BLANK = "\0\t\n\v\f\r ";

export function asciiTrimStartIndex(text: string): number {
  let start = 0;
  while (start < text.length && ASCII_BLANK.includes(text[start]!)) start++;
  return start;
}

export function asciiTrimEndIndex(text: string): number {
  // 从末尾扫描，避免尾锚定正则在正文中的长空白处反复回溯。
  let end = text.length;
  while (end > 0 && ASCII_BLANK.includes(text[end - 1]!)) end--;
  return end;
}

export function trimStartAscii(text: string): string {
  return text.slice(asciiTrimStartIndex(text));
}

export function trimEndAscii(text: string): string {
  return text.slice(0, asciiTrimEndIndex(text));
}

export function trimAscii(text: string): string {
  const start = asciiTrimStartIndex(text);
  return start === text.length ? "" : text.slice(start, asciiTrimEndIndex(text));
}

export function isBlankAscii(text: string): boolean {
  return asciiTrimStartIndex(text) === text.length;
}
