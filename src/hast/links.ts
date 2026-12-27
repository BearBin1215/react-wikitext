import type { WikitextNode } from "../ast/model";
import { titleLiteral } from "../core/title";
import { displayLinkParts, titleFirstLetter } from "../site/title";
import type { BuildContext } from "./primitives";
import { sanitizeHref } from "./sanitize";
import type { WikitextLinkRequest, WikitextResolvedLink } from "./types";

/** 无站点标题数据时，按根节点的首字母规则处理字面目标。 */
export function titleText(context: BuildContext, target: string | readonly string[]): string {
  const title =
    typeof target === "string" ? titleLiteral(target) : displayLinkParts(target, titleLiteral);
  const text = title.trim().replace(/^:/u, "").trim();
  return context.ast.capitalLinks === false ? text : titleFirstLetter(text);
}

/** 分类、文件与重定向没有独立链接节点，按请求构造对应的 resolver 上下文。 */
export function resolveAuxiliaryLink(
  context: BuildContext,
  node: WikitextNode,
  request: WikitextLinkRequest,
): WikitextResolvedLink | null | undefined {
  const siteTitle = node.type === "file" || node.type === "redirect" ? node.siteTitle : undefined;
  return context.resolveLink?.(request, {
    document: context.document,
    ast: context.ast,
    node: {
      type: "link",
      id: node.id,
      ...request,
      ...(request.kind === "internal" && siteTitle && siteTitle.page === request.page
        ? { siteTitle }
        : {}),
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
