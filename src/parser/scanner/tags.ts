import { galleryLines, type ExtensionMode } from "../../lexical/tags";
import { content, node, text, type ScanContext, type Token } from "./context";
import { scanGalleryLine } from "./links";
import { scanAttributes } from "./tagAttributes";

export function hidden(source: string, start: number, end: number): Token {
  return node("noinclude", start, end, [text(source, start, end)]);
}

function gallery(ctx: ScanContext, start: number, end: number): Token[] {
  const result: Token[] = [];
  let minimum = 0;
  for (const [from, to] of galleryLines(ctx.source, start, end)) {
    const item = scanGalleryLine(ctx, from, to);
    // 空行仅有文本节点，图片行还须保留文件目标和所有参数。
    minimum += 1 + (Array.isArray(item.children) ? item.children.length : 0);
    ctx.requireNodes(minimum);
    result.push(item);
  }
  return result;
}

function extensionBody(
  ctx: ScanContext,
  mode: ExtensionMode,
  selfClosing: boolean,
  start: number,
  end: number,
): Token["children"] {
  if (mode === "raw") return [text(ctx.source, start, end)];
  if (selfClosing) return [];
  if (mode === "gallery") return gallery(ctx, start, end);
  return content(start, end, mode);
}

/** HTML 开闭标签独立成节点。扩展、includeonly 与注释连同其正文占用一个区间。 */
export function scanTag(ctx: ScanContext, start: number, end: number): Token | undefined {
  const { source } = ctx;
  const stop = ctx.close(start);
  if (stop === undefined || stop > end) return undefined;
  if (source.startsWith("<!--", start)) {
    const closed = stop >= start + 7 && source.endsWith("-->", stop);
    return node("comment", start, stop, [text(source, start + 4, closed ? stop - 3 : stop)], {
      closed,
    });
  }
  const tag = ctx.tag(start);
  if (!tag) return undefined;
  const { name, closing, selfClosing, attrsStart, attrsEnd, after } = tag;
  if (tag.mode === "html" && (name === "meta" || name === "link")) return text(source, start, stop);
  if (tag.mode === "hidden") return hidden(source, start, stop);
  if (tag.mode !== "html") {
    const { innerEnd } = tag;
    const closed = innerEnd < stop;
    const innerStart = selfClosing ? stop - 1 : after;
    if (tag.mode === "include") {
      return node(
        "include",
        start,
        stop,
        [text(source, attrsStart, attrsEnd), text(source, innerStart, innerEnd)],
        { name, closed, selfClosing },
      );
    }
    const { token, attributes } = scanAttributes(ctx, attrsStart, attrsEnd, "ext", name);
    const body = extensionBody(ctx, tag.mode, selfClosing, innerStart, innerEnd);
    return node(
      "ext",
      start,
      stop,
      [token, node("ext-inner", innerStart, innerEnd, body, { name })],
      { name, closed, selfClosing },
      attributes,
    );
  }
  const { token, attributes } = scanAttributes(ctx, attrsStart, attrsEnd, "html", name);
  return node("html", start, stop, [token], { name, closing, selfClosing }, attributes);
}
