import { decodeHTMLStrict } from "entities";

/** text token 按换行切分后的一段；换行符不进入 `text`。 */
interface TextLineSegment {
  readonly text: string;
  /** `text` 在源码中的起点。 */
  readonly start: number;
  /** 是否以换行符结束；末尾换行后不再产生空段，文档末尾的虚拟空行由块级规则补计。 */
  readonly hasNewline: boolean;
}

/** 按 `\n` 切分 text token；保留每段起点，供块级状态机逐行处理。 */
export function splitTextLines(text: string, start: number): TextLineSegment[] {
  const lines: TextLineSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const next = text.indexOf("\n", cursor);
    if (next < 0) {
      lines.push({ text: text.slice(cursor), start: start + cursor, hasNewline: false });
      break;
    }
    lines.push({ text: text.slice(cursor, next), start: start + cursor, hasNewline: true });
    cursor = next + 1;
  }
  return lines;
}

function normalizeInlineText(text: string): string {
  return text.replace(/\n/gu, " ");
}

/** 语义文本只在这里解码一次实体；后续 HAST 与 React 阶段不再解码。 */
export function decodeText(text: string): string {
  return decodeHTMLStrict(normalizeInlineText(text));
}

export function decodeRawText(text: string): string {
  return decodeHTMLStrict(text);
}
