import type { ParserConfig } from "../../configs/types";
import { content, node, text, type ScanContext, type Token } from "./context";
import { scanGalleryLine } from "./links";
import { scanAttributes } from "./tagAttributes";

type ExtensionMode = "raw" | "gallery" | "pre" | "poem" | "references" | "cell" | "block";

export interface ScannedTag {
  mode: ExtensionMode | "html" | "hidden" | "include";
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrsStart: number;
  attrsEnd: number;
  after: number;
  /** 无正文时与开标签终点相同，自闭合扩展标签的空正文位于 > 前。 */
  innerEnd: number;
  stop: number;
}

function extensionMode(name: string): ExtensionMode {
  switch (name) {
    case "gallery":
    case "pre":
    case "poem":
    case "references":
      return name;
    case "ref":
      // 引用正文在第一个换行后才接受行首块标记。
      return "cell";
    case "indicator":
      return "block";
    default:
      return "raw";
  }
}

const PREFIX = /<(\/?)([a-zA-Z][\w.:-]*)(?=[\s/>])/uy;

function commentEnd(source: string, start: number, end: number): number | undefined {
  for (let i = start + 4; i + 2 < end; i++) {
    if (source[i] === "-" && source.startsWith("-->", i)) return i + 3;
  }
  return undefined;
}

/** 嵌入属性的注释不会提前结束标签。 */
function openingEnd(source: string, start: number, end: number): number | undefined {
  let cursor = start;
  while (cursor < end && source[cursor] !== ">") {
    if (source[cursor] === "<") {
      if (!source.startsWith("<!--", cursor)) return undefined;
      const comment = commentEnd(source, cursor, end);
      if (comment === undefined) return undefined;
      cursor = comment;
    } else {
      cursor++;
    }
  }
  return cursor < end ? cursor + 1 : undefined;
}

/** 扩展标签正文在第一个同名闭合标记处结束。索引仅存放本次扫描的闭合位置。 */
function closingIndex(source: string, extensions: ReadonlySet<string>): Map<string, number[]> {
  const index = new Map<string, number[]>();
  for (const match of source.matchAll(/<\/([a-zA-Z][\w.:-]*)\s*>/gu)) {
    const name = match[1]!.toLowerCase();
    if (!extensions.has(name)) continue;
    const end = match.index + match[0].length;
    const positions = index.get(name);
    if (positions) positions.push(end);
    else index.set(name, [end]);
  }
  return index;
}

function nextClosing(positions: number[] | undefined, after: number): number | undefined {
  if (!positions) return undefined;
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (positions[mid]! <= after) lo = mid + 1;
    else hi = mid;
  }
  return positions[lo];
}

/** 注释仅记录终点。标签保留属性和正文边界，实际构造节点时不再扫描开闭标记。 */
export function createTagScanner(
  source: string,
  config: ParserConfig,
): (start: number, end: number) => ScannedTag | number | undefined {
  const html = new Set(config.excludes?.includes("html") ? [] : config.html.flat());
  const extensions = new Set(config.ext);
  extensions.add("includeonly");
  let closings: Map<string, number[]> | undefined;
  return (start, end) => {
    if (source.startsWith("<!--", start)) {
      return commentEnd(source, start, end) ?? end;
    }
    PREFIX.lastIndex = start;
    const match = PREFIX.exec(source);
    if (!match) return undefined;
    const name = match[2]!.toLowerCase();
    const closing = match[1] === "/";
    const attrsStart = PREFIX.lastIndex;
    const after = openingEnd(source, attrsStart, end);
    if (after === undefined) return undefined;
    const selfClosing = source[after - 2] === "/";
    const attrsEnd = after - 1 - Number(selfClosing);
    let mode: ScannedTag["mode"] = "html";
    let stop = after;
    let innerEnd = after;
    if (name === "onlyinclude" || name === "noinclude") mode = "hidden";
    else if (!closing && extensions.has(name)) {
      mode = name === "includeonly" ? "include" : extensionMode(name);
      if (selfClosing) innerEnd = after - 1;
      else {
        closings ??= closingIndex(source, extensions);
        const close = nextClosing(closings.get(name), after);
        if (close !== undefined && close <= end) {
          stop = close;
          innerEnd = source.lastIndexOf("</", stop - 1);
        } else if (mode === "include") innerEnd = stop = end;
        else mode = "html";
      }
    }
    if (mode === "html" && !html.has(name)) return undefined;
    return { name, closing, selfClosing, attrsStart, attrsEnd, after, mode, stop, innerEnd };
  };
}

export function hidden(source: string, start: number, end: number): Token {
  return node("noinclude", start, end, [text(source, start, end)]);
}

function gallery(ctx: ScanContext, start: number, end: number): Token[] {
  if (start === end) return [];
  const result: Token[] = [];
  let minimum = 0;
  let line = start;
  for (let cursor = start; cursor <= end; cursor++) {
    if (cursor === end || ctx.source[cursor] === "\n") {
      const item = scanGalleryLine(ctx, line, cursor);
      // 空行仅有文本节点，图片行还须保留文件目标和所有参数。
      minimum += 1 + (Array.isArray(item.children) ? item.children.length : 0);
      ctx.requireNodes(minimum);
      result.push(item);
      line = cursor + 1;
    }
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
  if (mode === "references" && start === end) return [text(ctx.source, start, end)];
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
  if (name === "meta" || name === "link") return text(source, start, stop);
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
