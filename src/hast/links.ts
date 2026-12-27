import type { WikitextNode } from "../ast/model";
import { displayLinkParts, titleLiteral } from "../site/title";
import type { BuildContext } from "./primitives";
import { sanitizeHref } from "./sanitize";
import type { WikitextLinkRequest, WikitextResolvedLink } from "./types";

/**
 * 把 wikitext 目标转成 MediaWiki 的标题显示文本：下划线与连续空白折叠为单个空格，
 * 去掉前导冒号与 bidi 覆盖字符，按站点配置处理首字母。命名空间别名的规范化依赖站点配置，这里不做。
 */
export function titleText(context: BuildContext, target: string | readonly string[]): string {
  const title =
    typeof target === "string" ? titleLiteral(target) : displayLinkParts(target, titleLiteral);
  const text = title.trim().replace(/^:/u, "").trim();
  if (context.ast.capitalLinks === false) return text;
  const first = text.codePointAt(0);
  if (first === undefined) {
    return "";
  }
  const head = String.fromCodePoint(first);
  return head.toUpperCase() + text.slice(head.length);
}

/** 分类、文件与重定向没有独立链接节点，按请求构造对应的 resolver 上下文。 */
export function resolveAuxiliaryLink(
  context: BuildContext,
  node: WikitextNode,
  request: WikitextLinkRequest,
): WikitextResolvedLink | null | undefined {
  return context.resolveLink?.(request, {
    document: context.document,
    ast: context.ast,
    node: {
      type: "link",
      id: node.id,
      ...request,
      children: [],
      ...(node.origin ? { origin: node.origin } : {}),
    },
  });
}

/**
 * 按 resolver 空值规则得到最终地址：`undefined` 使用调用方给的默认地址，
 * `null` 或缺少 `href` 表示关闭导航；返回的地址仍会清洗。
 */
export function resolvedHref(
  context: BuildContext,
  resolved: WikitextResolvedLink | null | undefined,
  fallback: string | null,
): string | null {
  const value =
    resolved === null ? null : resolved === undefined ? fallback : (resolved.href ?? null);
  return value === null
    ? null
    : sanitizeHref(value, {
        allowRelative: value.startsWith("#") || context.policy.allowRelativeLinks,
      });
}

/** 通过 `resolveLink` 解析内部目标；没有可用地址时返回 null。 */
export function resolveInternalHref(
  context: BuildContext,
  node: WikitextNode,
  target: string,
  page?: string,
  fragment?: string,
): string | null {
  if (!context.resolveLink) {
    return null;
  }
  const resolved = resolveAuxiliaryLink(context, node, {
    kind: "internal",
    target,
    ...(page === undefined ? {} : { page }),
    ...(fragment === undefined ? {} : { fragment }),
  });
  return resolvedHref(context, resolved, null);
}
