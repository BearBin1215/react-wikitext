import { content, node, pipeSeparators, text, type ScanContext, type Token } from "./context";
import { resolveTitle } from "../../site/title";
import type { ParserConfig } from "../../site/types";
import { hasProtocol, scanExternal } from "./linkExternal";
import { imageParameter } from "./linkFiles";
import { title } from "./title";
import { asciiTrimEndIndex } from "../../core/whitespace";

const trails = new WeakMap<ParserConfig, Set<string>>();

function isSelf(ctx: ScanContext, namespace: number, name: string) {
  if (namespace === -1) return false;
  if (ctx.pageTitle === undefined)
    ctx.pageTitle = resolveTitle(ctx.config, ctx.pageName!.normalize()) ?? null;
  return ctx.pageTitle?.namespace === namespace && ctx.pageTitle.name === name;
}

/** 后缀只延长链接及其标签，不改变目标、显式标签或所属容器的边界。 */
function linkTrailEnd(ctx: ScanContext, start: number, limit: number): number {
  const { source, config } = ctx;
  if (!config.linkTrail || start === limit) return start;
  let letters = trails.get(config);
  if (!letters) {
    letters = new Set(config.linkTrail);
    trails.set(config, letters);
  }
  let end = start;
  while (end < limit) {
    const char = String.fromCodePoint(source.codePointAt(end)!);
    if (end + char.length > limit || !letters.has(char)) break;
    end += char.length;
  }
  return end;
}

/** 块边界只切普通链接。判断文件与分类时不构造选项或排序键。 */
export function isEmbeddedLink(ctx: ScanContext, start: number, close: number): boolean {
  const end = ctx.nextSeparator(start + 2, close - 2, "|") ?? close - 2;
  const kind = title(ctx, start + 2, end, "link")?.kind;
  return kind === "file" || kind === "category";
}

/** 文件和画廊按顶层竖线分隔全部参数，普通链接只有第一根竖线分隔目标与标签。 */
function internalLink(
  ctx: ScanContext,
  start: number,
  end: number,
  kind: "link" | "gallery-image" | "redirect-target",
  limit = end,
): Token | undefined {
  const gallery = kind === "gallery-image";
  if (kind === "link" && ctx.close(start + 1) !== undefined) return undefined;
  const from = gallery ? start : start + 2;
  let to = gallery ? end : end - 2;
  const targetEnd = ctx.nextSeparator(from, to, "|") ?? to;
  const raw = ctx.source.slice(from, targetEnd);
  if (gallery && raw.includes("<!--")) return undefined;
  if (kind === "redirect-target" && hasProtocol(ctx.config, raw)) return undefined;
  const target = title(ctx, from, targetEnd, kind);
  if (!target) return undefined;
  const file = gallery || target.kind === "file";
  const empty = !target.name && !target.nameParts && !target.fragment;
  if (empty && (kind !== "link" || raw.trim() || targetEnd === to)) return undefined;
  if (!file && targetEnd < to) {
    let bracket = false;
    let last: string | undefined;
    for (let i = targetEnd + 1; i < to; i++) {
      if (ctx.source.startsWith("[[", i)) return undefined;
      bracket ||= ctx.source[i] === "[";
      const after = ctx.close(i);
      if (after !== undefined && after <= to) {
        const comment = ctx.source.startsWith("<!--", i);
        i = after - 1;
        if (comment) continue;
      }
      last = ctx.source[i];
    }
    // 仅在正文标签内接收多出的 ]，不能借用文件等外层容器的结束符。
    if (
      target.kind === "link" &&
      end < limit &&
      ctx.source[end] === "]" &&
      (!last || (bracket && last !== "]"))
    ) {
      end++;
      to++;
    } else if (empty && !last) return undefined;
  }
  const field = node(
    "link-target",
    from,
    targetEnd,
    target.hasSwitch || raw.includes("{") || raw.includes("<")
      ? content(from, targetEnd, target.hasSwitch ? "link-target-switches" : "link-target")
      : [text(ctx.source, from, targetEnd)],
  );
  const children = [field];
  const props: Token["props"] = {};
  if (target.nameParts) {
    field.nameParts = target.nameParts;
    props.dynamic = true;
  } else props.name = target.name;
  if (file && targetEnd < to) {
    // 仅末尾的静态文字可能提供 .svg 或 .pdf 等扩展名。
    const suffix = target.name ?? target.nameParts.at(-1);
    const filename = typeof suffix === "string" ? suffix : "";
    // 先核对文件、目标及所有参数的最小预算，超限时不构造参数节点。
    const separators = pipeSeparators(ctx, targetEnd, to);
    ctx.requireNodes(3 + separators.length);
    for (let i = 0; i < separators.length; i++) {
      children.push(
        imageParameter(ctx, separators[i]! + 1, separators[i + 1] ?? to, filename, gallery),
      );
    }
  } else if (targetEnd < to) {
    // 重定向不展示标签，但其中的调用仍参与预处理。
    const redirect = kind === "redirect-target";
    children.push(
      node(
        redirect ? "noinclude" : "link-text",
        targetEnd + 1,
        to,
        content(targetEnd + 1, to, redirect ? "link-target" : "link"),
      ),
    );
  }
  if (file && target.prefix) props.namespace = target.prefix;
  const type = gallery && target.namespace !== 6 ? "gallery-link" : target.kind;
  if ((type === "link" || type === "redirect-target" || type === "gallery-link") && target.name) {
    const self =
      type !== "redirect-target" && ctx.pageName
        ? isSelf(ctx, target.namespace, target.name)
        : undefined;
    if (target.siteTitle || self) {
      props.siteTitle = true;
      if (self !== undefined) props.self = self;
      if (target.relative?.label) props.relativeLabel = target.relative.label;
    }
  }
  if (kind === "link" && type === "link") {
    const stop = linkTrailEnd(ctx, end, limit);
    if (stop > end) {
      children.push(node("link-trail", end, stop));
      end = stop;
    }
  }
  return node(type, start, end, children, props);
}

export function scanLink(ctx: ScanContext, start: number, end: number): Token | undefined {
  if (!ctx.source.startsWith("[[", start)) return scanExternal(ctx, start, end);
  const close = ctx.close(start);
  if (close === undefined || close > end) return undefined;
  return internalLink(ctx, start, close, "link", end);
}

/** 只拆开已通过完整校验的正文内链。链接目标留在首段，标签各段独立占用自己的源码。 */
export function splitLink(
  ctx: ScanContext,
  start: number,
  limit: number,
  stop: number,
  resume?: number,
) {
  const link = scanLink(ctx, start, limit);
  if (link?.type !== "link" || !Array.isArray(link.children)) return;
  const [, label, trail] = link.children;
  if (!label || label.start > stop || label.end < (resume ?? stop)) return;
  const labelEnd = label.end;
  const end = label.start + asciiTrimEndIndex(ctx.source.slice(label.start, stop));
  const parts = (ctx.linkParts ??= new Map());
  if (resume === undefined) link.props.labelEnd = labelEnd;
  else {
    link.props.resume = resume;
    const rest = node("link-text", resume, labelEnd, content(resume, labelEnd, "link"));
    parts.set(resume, node("link-continuation", resume, link.end, trail ? [rest, trail] : [rest]));
  }
  link.end = label.end = end;
  label.children = content(label.start, end, "link");
  link.children.length = 2;
  parts.set(link.start, link);
  return labelEnd;
}

export function scanGalleryLine(ctx: ScanContext, start: number, end: number): Token {
  if (start === end) return text(ctx.source, start, end);
  return (
    internalLink(ctx, start, end, "gallery-image") ??
    node("noinclude", start, end, [text(ctx.source, start, end)])
  );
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
