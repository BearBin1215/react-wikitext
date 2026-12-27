import { decodeHTMLStrict } from "entities";
import type { WikitextSyntaxAttribute } from "../../syntax/model";
import { content, node, text, type ScanContext, type Token } from "./context";

type AttributeKind = "table" | "ext" | "html";

/** 每项属性始终包含属性节点、键、键文本和值容器。 */
export const MIN_ATTRIBUTE_NODES = 4;

function skipSpace(source: string, start: number, end: number): number {
  let cursor = start;
  while (cursor < end && /\s/u.test(source[cursor]!)) cursor++;
  return cursor;
}

/** 模板实参中的空白、引号或等号不结束外层的属性。扩展标签属性按原文读取。 */
function fieldEnd(
  ctx: ScanContext,
  start: number,
  end: number,
  kind: AttributeKind,
  field: "key" | "value" | '"' | "'",
): number {
  const { source } = ctx;
  let cursor = start;
  while (cursor < end) {
    const char = source[cursor]!;
    if (kind !== "ext" && (char === "{" || char === "<")) {
      const stop = ctx.close(cursor);
      if (stop !== undefined && stop <= end) {
        cursor = stop;
        continue;
      }
    }
    if (field === "key" || field === "value") {
      if (/\s/u.test(char) || (field === "key" && char === "=")) break;
    } else if (char === field) break;
    cursor++;
  }
  return cursor;
}

/** 保留属性本身、键值与中间未识别文本的区间。仅在导出属性值时解码实体。 */
export function scanAttributes(
  ctx: ScanContext,
  start: number,
  end: number,
  kind: AttributeKind,
  name: string,
): { token: Token; attributes: WikitextSyntaxAttribute[] } {
  const { source } = ctx;
  const children: Token[] = [];
  const attributes: WikitextSyntaxAttribute[] = [];
  const valueContent = (from: number, to: number): Token["children"] =>
    kind !== "ext" && from < to && /[<{]/u.test(source.slice(from, to))
      ? content(from, to, "attribute")
      : [text(source, from, to)];
  let pending = start;
  const flush = (to: number): void => {
    if (pending < to) {
      children.push(node(`${kind}-attr-dirty`, pending, to, valueContent(pending, to)));
    }
  };
  let cursor = start;
  while (cursor < end) {
    const from = skipSpace(source, cursor, end);
    if (from === end) break;
    const keyEnd = fieldEnd(ctx, from, end, kind, "key");
    if (keyEnd === from) {
      cursor = from + 1;
      continue;
    }
    const key = source.slice(from, keyEnd).toLowerCase();
    const equals = skipSpace(source, keyEnd, end);
    const hasValue = equals < end && source[equals] === "=";
    let valueStart = keyEnd;
    let valueEnd = keyEnd;
    cursor = keyEnd;
    if (hasValue) {
      valueStart = skipSpace(source, equals + 1, end);
      const quote = valueStart < end ? source[valueStart] : undefined;
      if (quote === '"' || quote === "'") {
        valueStart++;
        valueEnd = fieldEnd(ctx, valueStart, end, kind, quote);
        cursor = Math.min(valueEnd + 1, end);
      } else {
        valueEnd = fieldEnd(ctx, valueStart, end, kind, "value");
        cursor = valueEnd;
      }
    }
    if (!/^[\p{L}\p{N}_:.-]+$/u.test(key)) continue;
    ctx.requireNodes(1 + MIN_ATTRIBUTE_NODES * (attributes.length + 1));
    flush(from);
    const fields = [
      node("attr-key", from, keyEnd, [text(source, from, keyEnd)]),
      node("attr-value", valueStart, valueEnd, hasValue ? valueContent(valueStart, valueEnd) : []),
    ];
    children.push(node(`${kind}-attr`, from, cursor, fields, { name: key }));
    attributes.push({
      name: key,
      value: valueStart === valueEnd ? null : decodeHTMLStrict(source.slice(valueStart, valueEnd)),
      range: [from, cursor],
    });
    pending = cursor;
  }
  flush(end);
  return { token: node(`${kind}-attrs`, start, end, children, { name }), attributes };
}
