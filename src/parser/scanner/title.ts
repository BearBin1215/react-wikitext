import { decodeHTMLStrict } from "entities";
import type { WikitextRange } from "../../core/source/types";
import { INVALID_TITLE_TEXT, RELATIVE_TITLE_SEGMENT, titleLiteral } from "../../core/title";
import { resolveTitle } from "../../site/title";
import { decodeLinkTarget } from "../../core/url";
import type { ScanContext } from "./context";
import { readBehaviorSwitch } from "./inline";
import { hasProtocol } from "./linkExternal";

type LinkKind = "link" | "category" | "file" | "gallery-image" | "redirect-target" | "template";
type TitleContext = Pick<
  ScanContext,
  "config" | "pageName" | "source" | "close" | "braces" | "toc"
>;

/** 只校验可见的静态标题。注释不占宽度，调用和转换规则内部的标记不属于外层标题。 */
function titleParts(ctx: TitleContext, start: number, end: number, kind: LinkKind) {
  const { source } = ctx;
  const template = kind === "template";
  let value = "";
  let literal = "";
  let fragment = false;
  let hasCall = false;
  let hasSwitch = false;
  let composed = false;
  // 连续源码和实体解码结果各做一次 NFC。去注释和百分号解码本身不跨边界合并字符。
  function compose(text: string): string {
    const result = text.normalize();
    composed ||= result !== text;
    return result;
  }
  let tail: (string | WikitextRange)[] | undefined;
  let from = start;
  for (let i = start; i <= end; i++) {
    if (i < end) {
      // 外层目标遇到裸左方括号即失效，不能把每个内链的全文都重新扫描一遍。
      if (!template && source[i] === "[") return undefined;
      if (kind === "link" && source[i] === "_") {
        const control = readBehaviorSwitch(ctx, i, end);
        if (control) {
          // 更早的候选可能在目标内受保护的调用中，只有直接出现的开关能切断标题。
          const offset = ctx.toc?.offset;
          if (
            offset !== undefined &&
            offset >= start &&
            offset <= i &&
            control.name.toLowerCase() === "toc"
          )
            return undefined;
          hasSwitch = true;
          literal += compose(source.slice(from, i));
          from = control.end;
          i = from - 1;
          continue;
        }
      }
      if (!"{<-".includes(source[i]!)) continue;
    }
    const close = i === end ? end : ctx.close(i);
    if (close === undefined || close > end) continue;
    literal += compose(source.slice(from, i));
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
      const entities = decodeHTMLStrict(decoded);
      const plain = entities === decoded ? decoded : compose(entities);
      const hash = plain.indexOf("#");
      fragment = hash >= 0;
      const rawPage = fragment ? plain.slice(0, hash) : plain;
      const page = titleLiteral(rawPage);
      if (!template && INVALID_TITLE_TEXT.test(page)) return undefined;
      if (!tail) value = template ? page : rawPage;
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
  return { value, fragment, tail, hasCall, hasSwitch, composed };
}

/** 转换规则两端的连字符属于路径段。分段校验时保留它们，避免把相邻的点当成独立路径段。 */
function hasRelativeSegment(source: string, name: string, tail: (string | WikitextRange)[]) {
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
export function title(ctx: TitleContext, start: number, end: number, kind: LinkKind) {
  const parts = titleParts(ctx, start, end, kind);
  if (!parts) return undefined;
  const { value, fragment } = parts;
  // 动态模板名中的换行需在校验后处理。链接标签保留目标的原始空格和下划线。
  const normalized = kind === "template" ? value.replace(/\s+/gu, " ") : value;
  const target = resolveTitle(ctx.config, normalized, {
    pageName: kind === "gallery-image" ? undefined : ctx.pageName,
    namespace: kind === "gallery-image" ? 6 : kind === "template" ? 10 : 0,
    dynamic: !!parts.tail,
  });
  if (!target) return undefined;
  const { name, escaped, namespace, prefix, relative, siteTitle } = target;
  if (
    parts.tail &&
    !parts.hasCall &&
    hasRelativeSegment(ctx.source, prefix ? name.slice(prefix.length + 1) : name, parts.tail)
  )
    return undefined;
  if (kind === "gallery-image" && (!name || parts.tail || /[{}]/u.test(name))) return undefined;
  if (kind === "link" && !escaped) {
    if (namespace === 6) kind = "file";
    if (namespace === 14) kind = "category";
  }
  const fields = parts.tail ? { nameParts: [name, ...parts.tail] } : { name };
  return {
    ...fields,
    kind,
    fragment,
    prefix,
    namespace,
    relative,
    siteTitle: siteTitle || parts.composed,
    hasSwitch: parts.hasSwitch,
  };
}
