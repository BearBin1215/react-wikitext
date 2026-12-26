import type { ParserConfig } from "../../configs/types";
import { content, node, text, type ScanContext, type Token } from "./context";

// 站点配置给出以 | 分隔的协议前缀。这里只识别语法，最终能否跳转由渲染策略决定。
const protocols = new WeakMap<ParserConfig, Map<string, string[]>>();

export function protocolEnd(
  ctx: Pick<ScanContext, "source" | "config">,
  start: number,
  end: number,
): number | undefined {
  const { source, config } = ctx;
  let index = protocols.get(config);
  if (!index) {
    index = new Map();
    for (const value of config.protocol.split("|")) {
      const prefix = value.toLowerCase();
      if (!/^[a-z][a-z0-9+.-]*:(?:\/\/)?$/u.test(prefix)) continue;
      const key = prefix[0]!;
      const group = index.get(key) ?? [];
      group.push(prefix);
      index.set(key, group);
    }
    protocols.set(config, index);
  }
  const group = index.get(source[start]?.toLowerCase() ?? "");
  if (!group) return undefined;
  for (const prefix of group) {
    const next = start + prefix.length;
    if (next < end && source.slice(start, next).toLowerCase() === prefix) return next;
  }
  return undefined;
}

const MAGIC =
  /(?:(?:RFC|PMID)[ \t]+\d+|ISBN[ \t]+(?:97[89][ \t-]*)?(?:\d[ \t-]*){9}[\dXx])(?![\p{L}\p{N}_])/uy;
const IP_LITERAL = /\[[\da-f:.]+\]/iuy;

/** URL 中的方括号只在地址开头的 IPv6 字面量中成对出现。 */
function urlEnd(source: string, start: number, end: number): number {
  let cursor = start;
  if (source[cursor] === "[") {
    IP_LITERAL.lastIndex = cursor;
    if (IP_LITERAL.test(source) && IP_LITERAL.lastIndex <= end) cursor = IP_LITERAL.lastIndex;
  }
  while (cursor < end && !/[\s[\]<>"{}]/u.test(source[cursor]!)) {
    if (source.startsWith("''", cursor)) break;
    cursor++;
  }
  return cursor;
}

/** 裸链接末尾的标点属于正文，实体的分号和 URL 内括号的右半部分除外。 */
function trimPunctuation(source: string, start: number, end: number): number {
  const opening = source.slice(start, end).includes("(");
  while (end > start) {
    const last = source[end - 1]!;
    if (
      last === ";" &&
      /[a-z\d]/iu.test(source[end - 2]!) &&
      /&(?:#\d+|#x[\da-f]+|[a-z]\w*);$/iu.test(source.slice(start, end))
    )
      break;
    if (!/[.,!?;:]/u.test(last) && (opening || last !== ")")) break;
    end--;
  }
  return end;
}

/** 外链配对与语法扫描共用 URL 边界，避免把 IPv6 地址中的 ] 当作标签结束。 */
export function bracketUrlEnd(
  ctx: Pick<ScanContext, "source" | "config">,
  start: number,
  end: number,
): number | undefined {
  const begin = start + 1;
  const body = ctx.source.startsWith("//", begin) ? begin + 2 : protocolEnd(ctx, begin, end);
  if (body === undefined || body >= end) return undefined;
  const stop = urlEnd(ctx.source, body, end);
  return stop === body ? undefined : stop;
}

export function scanExternal(ctx: ScanContext, start: number, end: number): Token | undefined {
  const { source } = ctx;
  if (source[start] !== "[") {
    if (start > 0 && /[\p{L}\p{N}_]/u.test(source[start - 1]!)) return undefined;
    MAGIC.lastIndex = start;
    if (MAGIC.test(source) && MAGIC.lastIndex <= end) {
      const stop = MAGIC.lastIndex;
      return node("magic-link", start, stop, [text(source, start, stop)]);
    }
    const body = protocolEnd(ctx, start, end);
    if (body === undefined) return undefined;
    const trimmed = trimPunctuation(source, body, urlEnd(source, body, end));
    if (trimmed <= body) return undefined;
    return node("free-ext-link", start, trimmed, [text(source, start, trimmed)]);
  }
  const after = ctx.close(start);
  if (after === undefined || after > end) return undefined;
  const close = after - 1;
  const url = start + 1;
  const stop = bracketUrlEnd(ctx, start, close);
  if (stop === undefined) return undefined;
  let label = stop;
  while (label < close && /[ \t]/u.test(source[label]!)) label++;
  const children = [node("ext-link-url", url, stop, [text(source, url, stop)])];
  if (label < close)
    children.push(node("ext-link-text", label, close, content(label, close, "link")));
  return node("ext-link", start, after, children);
}
