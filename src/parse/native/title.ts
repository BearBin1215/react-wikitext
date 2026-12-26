import { decodeHTMLStrict } from "entities";
import { INVALID_TITLE_TEXT, RELATIVE_TITLE_SEGMENT } from "../../shared/title";
import { decodeLinkTarget } from "../../shared/url";
import type { ScanContext } from "./context";

type LinkKind = "link" | "category" | "file" | "gallery-image" | "redirect-target" | "template";

/** 只校验可见的静态标题。注释不占宽度，调用和转换规则内部的标记不属于外层标题。 */
function titleParts(ctx: ScanContext, start: number, end: number, template: boolean) {
  const { source } = ctx;
  let value = "";
  let literal = "";
  let fragment = false;
  let dynamic = false;
  let from = start;
  for (let i = start; i <= end; i++) {
    if (i < end) {
      // 外层目标遇到裸左方括号即失效，不能把每个内链的全文都重新扫描一遍。
      if (!template && source[i] === "[") return undefined;
      if (!"{<-".includes(source[i]!)) continue;
    }
    const close = i === end ? end : ctx.close(i);
    if (close === undefined || close > end) continue;
    literal += source.slice(from, i);
    if (i < end && source.startsWith("<!--", i)) {
      from = close;
      i = close - 1;
      continue;
    }
    if (i < end && source[i] === "<") return undefined;
    // 原文中的定界符影响整个链接。解码后的标题限制只作用于页名，片段可以包含编码标点。
    if (!template && /[\n[\]{}<>|]/u.test(literal)) return undefined;
    if (!fragment) {
      // 内链允许 URL 转义。模板名中的百分号序列按原文验证，不可解码为另一个模板名。
      const plain = decodeHTMLStrict(template ? literal : decodeLinkTarget(literal));
      const hash = plain.indexOf("#");
      fragment = hash >= 0;
      const page = fragment ? plain.slice(0, hash) : plain;
      if (!template && INVALID_TITLE_TEXT.test(page)) return undefined;
      value += page;
    }
    literal = "";
    if (i === end) break;
    if (!fragment) {
      dynamic ||= ctx.braces(i) !== undefined;
      value += source.slice(i, close);
    }
    from = close;
    i = close - 1;
  }
  // 动态模板名在实参求值后整体验证，允许调用两侧的字符共同组成合法页名。
  if (template && !dynamic && INVALID_TITLE_TEXT.test(fragment ? value.trimStart() : value.trim()))
    return undefined;
  return { value, fragment, dynamic };
}

/** 标题名用于分类和文件识别，原始目标及片段仍由 link-target 保留。 */
export function title(ctx: ScanContext, start: number, end: number, kind: LinkKind) {
  const { nsid, namespaces } = ctx.config;
  const parts = titleParts(ctx, start, end, kind === "template");
  if (!parts) return undefined;
  const { value, fragment } = parts;
  const target = value.replace(/[\s_]+/gu, " ").trim();
  const escaped = target.startsWith(":");
  let name = escaped ? target.slice(1).trimStart() : target;
  if (name.startsWith(":")) return undefined;
  let namespace = escaped ? 0 : kind === "gallery-image" ? 6 : kind === "template" ? 10 : 0;
  if (name.startsWith("/") && ctx.pageName && kind !== "gallery-image") {
    name = ctx.pageName + name;
    namespace = 0;
  }
  const colon = name.indexOf(":");
  if (colon > 0) {
    const prefix = name.slice(0, colon).trimEnd().toLowerCase();
    const id = Object.hasOwn(nsid, prefix) ? nsid[prefix] : undefined;
    if (id !== undefined) {
      namespace = id;
      name = name.slice(colon + 1).trimStart();
      if (!name) return undefined;
    }
  }
  // 下划线、冒号或命名空间前缀可能遮住首尾的 . 和 .. 路径段。
  if (!parts.dynamic && RELATIVE_TITLE_SEGMENT.test(name)) return undefined;
  if (kind === "gallery-image" && (!name || /[{}]/u.test(name))) return undefined;
  if (kind === "link" && !escaped) {
    if (namespace === 6) kind = "file";
    if (namespace === 14) kind = "category";
  }
  const prefix = namespaces[namespace]?.replaceAll(" ", "_");
  if (ctx.config.capitalLinks !== false)
    name = name.replace(/^./u, (letter) => letter.toUpperCase());
  if (prefix && name) name = prefix + ":" + name;
  return { name: name.replaceAll(" ", "_"), kind, fragment, prefix, namespace };
}
