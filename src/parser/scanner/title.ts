import { decodeHTMLStrict } from "entities";
import type { WikitextRange } from "../../core/source/types";
import { INVALID_TITLE_TEXT, RELATIVE_TITLE_SEGMENT, titleLiteral } from "../../site/title";
import { decodeLinkTarget } from "../../core/url";
import type { ScanContext } from "./context";
import { readBehaviorSwitch } from "./inline";
import { hasProtocol } from "./linkExternal";

type LinkKind = "link" | "category" | "file" | "gallery-image" | "redirect-target" | "template";

/** 只校验可见的静态标题。注释不占宽度，调用和转换规则内部的标记不属于外层标题。 */
function titleParts(ctx: ScanContext, start: number, end: number, kind: LinkKind) {
  const { source } = ctx;
  const template = kind === "template";
  let value = "";
  let literal = "";
  let fragment = false;
  let hasCall = false;
  let hasSwitch = false;
  let tail: (string | WikitextRange)[] | undefined;
  let from = start;
  for (let i = start; i <= end; i++) {
    if (i < end) {
      // 外层目标遇到裸左方括号即失效，不能把每个内链的全文都重新扫描一遍。
      if (!template && source[i] === "[") return undefined;
      if (kind === "link" && source[i] === "_") {
        const control = readBehaviorSwitch(ctx, i, end);
        if (control) {
          hasSwitch = true;
          literal += source.slice(from, i);
          from = control.end;
          i = from - 1;
          continue;
        }
      }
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
      const decoded = template ? literal : decodeLinkTarget(literal);
      // 协议判断在实体解码前。百分号转义拼出的协议会使内链失效，不能据此新建外链。
      if (kind === "link" && !tail && hasProtocol(ctx.config, decoded)) return undefined;
      const plain = decodeHTMLStrict(decoded);
      const hash = plain.indexOf("#");
      fragment = hash >= 0;
      const page = titleLiteral(fragment ? plain.slice(0, hash) : plain);
      if (!template && INVALID_TITLE_TEXT.test(page)) return undefined;
      if (!tail) value = page;
      else if (page) tail.push(page.replace(/\s+/gu, "_"));
    }
    literal = "";
    if (i === end) break;
    if (!fragment) {
      // 调用和转换规则都可能包含其他标题，只保存区间。仅调用能推迟标题校验。
      hasCall ||= ctx.braces(i) !== undefined;
      (tail ??= []).push([i, close]);
    }
    from = close;
    i = close - 1;
  }
  // 动态模板名在实参求值后整体验证，允许调用两侧的字符共同组成合法页名。
  if (
    template &&
    !hasCall &&
    (tail || INVALID_TITLE_TEXT.test(fragment ? value.trimStart() : value.trim()))
  )
    return undefined;
  const last = tail?.at(-1);
  if (tail && typeof last === "string") tail[tail.length - 1] = last.replace(/_$/u, "");
  return { value, fragment, tail, hasCall, hasSwitch };
}

/** 转换规则两端的连字符属于路径段。分段校验时保留它们，避免把相邻的点当成独立路径段。 */
function hasRelativeSegment(source: string, name: string, tail?: (string | WikitextRange)[]) {
  if (!tail) return RELATIVE_TITLE_SEGMENT.test(name);
  let part = name;
  for (const item of tail) {
    if (typeof item === "string") {
      part += item;
    } else {
      if (
        RELATIVE_TITLE_SEGMENT.test(part + "-") ||
        RELATIVE_TITLE_SEGMENT.test(source.slice(...item))
      )
        return true;
      part = "-";
    }
  }
  return RELATIVE_TITLE_SEGMENT.test(part);
}

/** 标题名用于分类和文件识别，原始目标及片段仍由 link-target 保留。 */
export function title(ctx: ScanContext, start: number, end: number, kind: LinkKind) {
  const { nsid, namespaces } = ctx.config;
  const parts = titleParts(ctx, start, end, kind);
  if (!parts) return undefined;
  const { value, fragment } = parts;
  // 字面量已合并普通空格。其余空白（如动态模板名中的换行）需在校验后处理。
  const normalized = /[^\S ]/u.test(value) ? value.replace(/\s+/gu, " ") : value;
  // 首个调用或转换规则前的空白属于标题内部，只能裁剪整个标题的两端。
  const target = parts.tail ? normalized.trimStart() : normalized.trim();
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
      if (!name && !parts.tail) return undefined;
    }
  }
  // 下划线、冒号或命名空间前缀可能遮住首尾的 . 和 .. 路径段。
  if (!parts.hasCall && hasRelativeSegment(ctx.source, name, parts.tail)) return undefined;
  if (kind === "gallery-image" && (!name || parts.tail || /[{}]/u.test(name))) return undefined;
  if (kind === "link" && !escaped) {
    if (namespace === 6) kind = "file";
    if (namespace === 14) kind = "category";
  }
  const prefix = namespaces[namespace]?.replaceAll(" ", "_");
  if (ctx.config.capitalLinks !== false)
    name = name.replace(/^./u, (letter) => letter.toUpperCase());
  if (prefix && (name || parts.tail)) name = prefix + ":" + name;
  name = name.replaceAll(" ", "_");
  const fields = parts.tail ? { nameParts: [name, ...parts.tail] } : { name };
  return { ...fields, kind, fragment, prefix, namespace, hasSwitch: parts.hasSwitch };
}
