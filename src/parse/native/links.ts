import { content, node, text, type ScanContext, type Token } from "./context";
import { protocolEnd, scanExternal } from "./linkExternal";
import { imageParameters } from "./linkFiles";
import { title } from "./title";

function linkPart(ctx: ScanContext, type: string, start: number, end: number): Token {
  const children =
    type === "noinclude"
      ? [text(ctx.source, start, end)]
      : content(start, end, type === "link-target" ? "link-target" : "link");
  return node(type, start, end, children);
}

/** 在扫描标签之前拒绝直接嵌套的内链，避免失败后对同一段内容反复解析。 */
function hasInnerLink(ctx: ScanContext, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (ctx.source.startsWith("[[", i)) return true;
    const after = ctx.close(i);
    if (after !== undefined && after <= end) i = after - 1;
  }
  return false;
}

/** 文件和画廊按顶层竖线分隔全部参数，普通链接只有第一根竖线分隔目标与标签。 */
function internalLink(
  ctx: ScanContext,
  start: number,
  end: number,
  kind: "link" | "gallery-image" | "redirect-target",
): Token | undefined {
  const gallery = kind === "gallery-image";
  const from = gallery ? start : start + 2;
  const to = gallery ? end : end - 2;
  const separators = ctx.split(from, to, "|", 1);
  const targetEnd = separators[0] ?? to;
  const raw = ctx.source.slice(from, targetEnd);
  if (gallery && raw.includes("<!--")) return undefined;
  if (!gallery && (raw.startsWith("//") || protocolEnd(ctx, from, targetEnd) !== undefined)) {
    return undefined;
  }
  const target = title(ctx, from, targetEnd, kind);
  if (!target) return undefined;
  if (!target.name && !target.nameParts && !target.fragment) {
    // [[|x]] 保留空目标。只有注释时等同 [[|]]，不生成没有正文和目标的链接。
    if (kind !== "link" || raw.trim()) return undefined;
    let label = targetEnd + 1;
    while (label < to && ctx.source.startsWith("<!--", label)) {
      const close = ctx.close(label);
      if (close === undefined || close > to) break;
      label = close;
    }
    if (label >= to) return undefined;
  }
  const file = gallery || target.kind === "file";
  if (!file && targetEnd < to && hasInnerLink(ctx, targetEnd + 1, to)) return undefined;
  // 标题已经校验过。没有调用、转换规则或注释时，无需再次扫描内部语法。
  const field =
    raw.includes("{") || raw.includes("<")
      ? linkPart(ctx, "link-target", from, targetEnd)
      : node("link-target", from, targetEnd, [text(ctx.source, from, targetEnd)]);
  const children = [field];
  const props: Token["props"] = {};
  if (target.nameParts) {
    field.nameParts = target.nameParts;
    props.dynamic = true;
  } else props.name = target.name;
  if (file && targetEnd < to) {
    for (const separator of ctx.split(targetEnd + 1, to, "|")) separators.push(separator);
    // 仅末尾的静态文字可能提供 .svg 或 .pdf 等扩展名。
    const suffix = target.name ?? target.nameParts.at(-1);
    for (const param of imageParameters(
      ctx,
      separators,
      to,
      typeof suffix === "string" ? suffix : "",
      gallery,
    ))
      children.push(param);
  } else if (targetEnd < to) {
    const labelType = kind === "redirect-target" ? "noinclude" : "link-text";
    children.push(linkPart(ctx, labelType, targetEnd + 1, to));
  }
  if (file && target.prefix) props.namespace = target.prefix;
  const type = gallery && target.namespace !== 6 ? "gallery-link" : target.kind;
  return node(type, start, end, children, props);
}

export function scanLink(ctx: ScanContext, start: number, end: number): Token | undefined {
  if (!ctx.source.startsWith("[[", start)) return scanExternal(ctx, start, end);
  const close = ctx.close(start);
  if (close === undefined || close > end) return undefined;
  return internalLink(ctx, start, close, "link");
}

export function scanGalleryLine(ctx: ScanContext, start: number, end: number): Token {
  if (start === end) return text(ctx.source, start, end);
  return internalLink(ctx, start, end, "gallery-image") ?? linkPart(ctx, "noinclude", start, end);
}

export function scanRedirect(ctx: ScanContext, start: number, end: number): Token | undefined {
  const { source, config } = ctx;
  let keyword = start;
  while (keyword < end && /\s/u.test(source[keyword]!)) keyword++;
  let alias = "";
  for (const name of config.redirection) {
    if (
      name.length > alias.length &&
      source.slice(keyword, keyword + name.length).toLowerCase() === name.toLowerCase()
    )
      alias = name;
  }
  if (!alias) return undefined;
  let open = keyword + alias.length;
  while (open < end && /\s/u.test(source[open]!)) open++;
  if (source[open] === ":") {
    open++;
    while (open < end && /\s/u.test(source[open]!)) open++;
  }
  if (!source.startsWith("[[", open)) return undefined;
  const close = ctx.close(open);
  if (close === undefined || close > end) return undefined;
  const target = internalLink(ctx, open, close, "redirect-target");
  if (!target) return undefined;
  const syntax = node("redirect-syntax", keyword, open, [text(source, keyword, open)]);
  let stop = close;
  while (stop < end && /\s/u.test(source[stop]!)) stop++;
  return node("redirect", start, stop, [syntax, target]);
}
