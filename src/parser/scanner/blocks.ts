import { content, node, text, type ScanContext, type ScanMode, type Token } from "./context";
import { readBehaviorSwitch } from "./inline";
import { isEmbeddedLink, splitLink } from "./links";

/** 注释与页面模式下的嵌入控制标记不占可见宽度，源码仍保留完整区间。 */
export function hiddenTagEnd(ctx: ScanContext, start: number, end: number): number | undefined {
  const close = ctx.close(start);
  if (close === undefined || close > end) return undefined;
  const mode = ctx.tag(start)?.mode;
  return mode === "hidden" || mode === "include" || ctx.source.startsWith("<!--", start)
    ? close
    : undefined;
}

/** 标题末尾之外的空白、注释与行为开关属于尾部区间，不参与标题文字与锚点。 */
function heading(ctx: ScanContext, start: number, end: number, mode: ScanMode): Token | undefined {
  const { source } = ctx;
  let opening = start;
  while (opening < end && source[opening] === "=") opening++;
  let cursor = opening;
  let closing = opening;
  let last = opening;
  let trailEnd = end;
  let crossing: number | undefined;
  // 第一行之后只吸收完整的空白行，分隔正文的最后一个换行仍交由外层处理。
  let firstLine = true;
  while (cursor < end) {
    const char = source[cursor];
    if (char === "\n") {
      // 诗文仅去掉最后一个换行，其余换行会在等号后插入 <br>，使标题失效。
      if (mode === "poem" && cursor + 1 < end) return undefined;
      trailEnd = cursor++;
      firstLine = false;
      continue;
    }
    if (char === " " || char === "\t") {
      cursor++;
      continue;
    }
    if (char === "<") {
      const close = hiddenTagEnd(ctx, cursor, end);
      if (close !== undefined) {
        cursor = close;
        continue;
      }
    }
    if (firstLine && char === "_") {
      const control = readBehaviorSwitch(ctx, cursor, end);
      if (control && control.name !== "toc") {
        cursor = control.end;
        continue;
      }
    }
    if (!firstLine) break;
    const close =
      char === "<" || char === "[" || char === "{" || char === "-" ? ctx.close(cursor) : undefined;
    if (close === undefined || close > end) cursor++;
    else {
      const line = ctx.lineBreak(cursor);
      if (
        line !== undefined &&
        char === "[" &&
        source[cursor + 1] === "[" &&
        !isEmbeddedLink(ctx, cursor, close)
      ) {
        // 跨行的双方括号不保护首行末尾的等号，内部调用和注释仍按各自的边界跳过。
        crossing = cursor;
        cursor += 2;
      } else cursor = line ?? close;
    }
    last = cursor;
    if (char === "=") closing = cursor;
  }
  if (last !== closing) return undefined;
  let equalCount = 0;
  while (equalCount < 6 && source[closing - equalCount - 1] === "=") equalCount++;
  const level = Math.min(opening - start, equalCount, Math.floor((closing - start - 1) / 2));
  if (level < 1) return undefined;
  const from = start + level;
  const to = closing - level;
  if (crossing !== undefined) splitLink(ctx, crossing, end, to, trailEnd + 1);
  return node(
    "heading",
    start,
    trailEnd,
    [
      node("heading-title", from, to, content(from, to)),
      node("heading-trail", closing, trailEnd, content(closing, trailEnd)),
    ],
    { level },
  );
}

/** 每个定义项的分号都开启一段列表标记，尾部空白随最后一段保留。 */
export function* splitListPrefix(source: string, token: Token): Iterable<Token> {
  let start = token.start;
  for (let cursor = start + 1; cursor < token.end; cursor++) {
    if (source[cursor] !== ";") continue;
    yield node("list", start, cursor, [text(source, start, cursor)]);
    start = cursor;
  }
  yield start === token.start
    ? token
    : node("list", start, token.end, [text(source, start, token.end)]);
}

/** 只在容器的有效行首调用。列表项的正文保留为同层标记，由归一化阶段组织层级。 */
export function scanBlock(
  ctx: ScanContext,
  start: number,
  end: number,
  mode: ScanMode,
): Token | undefined {
  const { source } = ctx;
  const char = source[start];
  if (char === "=" && !ctx.config.excludes?.includes("heading")) {
    return heading(ctx, start, end, mode);
  }
  if (char === "-" && start + 4 <= end && source.startsWith("----", start)) {
    if (ctx.config.excludes?.includes("hr")) return undefined;
    let stop = start + 4;
    while (stop < end && source[stop] === "-") stop++;
    return node("hr", start, stop, [text(source, start, stop)]);
  }
  if (!char || !"*#;:".includes(char) || ctx.config.excludes?.includes("list")) return undefined;
  let stop = start + 1;
  while (stop < end && "*#;:".includes(source[stop]!)) stop++;
  while (stop < end && /[^\S\n]/u.test(source[stop]!)) stop++;
  return node("list", start, stop, [text(source, start, stop)]);
}
