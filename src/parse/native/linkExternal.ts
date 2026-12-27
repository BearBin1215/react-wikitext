import type { ParserConfig } from "../../configs/types";
import { content, node, text, type ScanContext, type Token } from "./context";
import { readBehaviorSwitch } from "./inline";

type UrlContext = Pick<ScanContext, "source" | "config" | "close">;

interface BareControls {
  hidden?: [number, number][];
  toc?: number;
}

/** 注释和开关不占地址字符。裸链接需按可见文字裁剪末尾标点，保留对应的源码区间。 */
function skipControls(ctx: UrlContext, cursor: number, end: number, bare?: BareControls): number {
  const start = cursor;
  while (cursor < end) {
    const char = ctx.source[cursor];
    let next: number | undefined;
    if (char === "_") {
      const control = readBehaviorSwitch(ctx, cursor, end);
      if (bare && control?.name.toLowerCase() === "toc") bare.toc ??= cursor;
      next = control?.end;
    } else if (char === "<" && ctx.source.startsWith("<!--", cursor)) next = ctx.close(cursor);
    if (next === undefined || next > end) break;
    cursor = next;
  }
  if (bare && start < cursor) (bare.hidden ??= []).push([start, cursor]);
  return cursor;
}

// 站点配置给出以 | 分隔的协议前缀。这里只识别语法，最终能否跳转由渲染策略决定。
const protocols = new WeakMap<ParserConfig, Map<string, string[]>>();

function protocolGroup(config: ParserConfig, initial: string) {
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
  return index.get(initial.toLowerCase());
}

export function hasProtocol(config: ParserConfig, source: string): boolean {
  if (source.startsWith("//")) return true;
  const group = protocolGroup(config, source[0] ?? "");
  if (!group) return false;
  for (const prefix of group) {
    if (source.slice(0, prefix.length).toLowerCase() === prefix) return true;
  }
  return false;
}

const MAGIC =
  /(?:(?:RFC|PMID)[ \t]+\d+|ISBN[ \t]+(?:97[89][ \t-]*)?(?:\d[ \t-]*){9}[\dXx])(?![\p{L}\p{N}_])/uy;
const IP_LITERAL = /\[[\da-f:.]+\]/iuy;

/** URL 中的方括号只在地址开头的 IPv6 字面量中成对出现。 */
function urlEnd(ctx: UrlContext, start: number, end: number, bare?: BareControls): number {
  const { source } = ctx;
  let cursor = start;
  if (source[cursor] === "[") {
    IP_LITERAL.lastIndex = cursor;
    if (IP_LITERAL.test(source) && IP_LITERAL.lastIndex <= end) cursor = IP_LITERAL.lastIndex;
  }
  while (cursor < end) {
    if (source[cursor] === "<" || source[cursor] === "_") {
      cursor = skipControls(ctx, cursor, end, bare);
      if (cursor >= end) break;
    }
    if (/[\s[\]<>"{}]/u.test(source[cursor]!)) break;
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

function trimBare(source: string, start: number, end: number, hidden: BareControls["hidden"]) {
  if (!hidden) return trimPunctuation(source, start, end);
  let visible = "";
  let cursor = start;
  for (const [from, to] of hidden) {
    if (from < start) continue;
    if (from >= end) break;
    visible += source.slice(cursor, from);
    cursor = to;
  }
  visible += source.slice(cursor, end);
  let stop = start + trimPunctuation(visible, 0, visible.length);
  for (const [from, to] of hidden) {
    if (from >= stop) break;
    if (from >= start) stop += to - from;
  }
  return stop;
}

function address(ctx: UrlContext, begin: number, end: number, bracket: boolean) {
  if (begin >= end) return undefined;
  const { source } = ctx;
  const initial = source[begin]!;
  const group = bracket && initial === "/" ? ["//"] : protocolGroup(ctx.config, initial);
  if (!group) return undefined;
  prefix: for (const protocol of group) {
    // 首字符已由协议索引匹配。普通单词在第二个字符即可排除，无需建立地址区间。
    if (begin + protocol.length >= end) continue;
    let cursor = begin + 1;
    let bare: BareControls | undefined;
    for (let i = 1; i < protocol.length; i++) {
      if (source[cursor] === "_" || source[cursor] === "<") {
        cursor = skipControls(ctx, cursor, end, bracket ? undefined : (bare ??= {}));
      }
      if (cursor >= end || source[cursor]!.toLowerCase() !== protocol[i]) continue prefix;
      cursor++;
    }
    if (!bracket) bare ??= {};
    cursor = skipControls(ctx, cursor, end, bare);
    const stop = urlEnd(ctx, cursor, end, bare);
    if (stop <= cursor) continue;
    if (!bare) return { stop };
    const trimmed = trimBare(ctx.source, cursor, stop, bare.hidden);
    if (trimmed <= cursor) continue;
    const prefix =
      bare.toc !== undefined && bare.toc > cursor && bare.toc < trimmed
        ? trimBare(ctx.source, cursor, bare.toc, bare.hidden)
        : cursor;
    return {
      stop: trimmed,
      hidden: bare.hidden !== undefined && bare.hidden[0]![0] < trimmed,
      tocPrefixEnd: prefix > cursor ? prefix : undefined,
    };
  }
  return undefined;
}

/** 外链配对与语法扫描共用 URL 边界，避免把 IPv6 地址中的 ] 当作标签结束。 */
export function bracketUrlEnd(ctx: UrlContext, start: number, end: number): number | undefined {
  return address(ctx, skipControls(ctx, start + 1, end), end, true)?.stop;
}

export function scanExternal(ctx: ScanContext, start: number, end: number): Token | undefined {
  const { source } = ctx;
  if (source[start] !== "[") {
    MAGIC.lastIndex = start;
    if (MAGIC.test(source) && MAGIC.lastIndex <= end) {
      const stop = MAGIC.lastIndex;
      return node("magic-link", start, stop, [text(source, start, stop)]);
    }
    const url = address(ctx, start, end, false);
    if (!url) return undefined;
    const { stop, hidden, tocPrefixEnd } = url;
    if (!hidden) return node("free-ext-link", start, stop, [text(source, start, stop)]);
    const field = node("ext-link-url", start, stop, content(start, stop, "link-target-switches"));
    if (tocPrefixEnd !== undefined) field.props.tocPrefixEnd = tocPrefixEnd;
    return node("free-ext-link", start, stop, [field]);
  }
  const after = ctx.close(start);
  if (after === undefined || after > end) return undefined;
  const close = after - 1;
  const url = start + 1;
  const stop = bracketUrlEnd(ctx, start, close);
  if (stop === undefined) return undefined;
  let label = stop;
  while (label < close && /[ \t]/u.test(source[label]!)) label++;
  const parts = /[<_]/u.test(source.slice(url, stop))
    ? content(url, stop, "link-target-switches")
    : [text(source, url, stop)];
  const children = [node("ext-link-url", url, stop, parts)];
  if (label < close)
    children.push(node("ext-link-text", label, close, content(label, close, "link")));
  return node("ext-link", start, after, children);
}
