import type { WikitextLink, WikitextNode } from "../ast/model";
import { displayLinkParts } from "../shared/title";
import type { BuildContext } from "./primitives";
import { sanitizeHref } from "./sanitize";
import type { WikitextResolvedLink } from "./types";

/** MediaWiki 标题文本中等价于空白的字符：下划线、各类空格与行分隔符。 */
const TITLE_SPACES = /[ _\u00A0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu;

function titleLiteral(value: string): string {
  return value.replace(/[\u200E\u200F\u202A-\u202E]+/gu, "").replace(TITLE_SPACES, " ");
}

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

/** 为分类、文件说明页与重定向构造一个只用于 resolver 的链接描述节点。 */
export function auxiliaryLinkNode(
  node: WikitextNode,
  target: string,
  page?: string,
  fragment?: string,
  kind: WikitextLink["kind"] = "internal",
): WikitextLink {
  return {
    type: "link",
    id: node.id,
    kind,
    target,
    ...(page === undefined ? {} : { page }),
    ...(fragment === undefined ? {} : { fragment }),
    children: [],
    ...(node.origin ? { origin: node.origin } : {}),
  };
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
  const resolved = context.resolveLink(
    {
      kind: "internal",
      target,
      ...(page === undefined ? {} : { page }),
      ...(fragment === undefined ? {} : { fragment }),
    },
    {
      document: context.document,
      ast: context.ast,
      node: auxiliaryLinkNode(node, target, page, fragment),
    },
  );
  return resolvedHref(context, resolved, null);
}
