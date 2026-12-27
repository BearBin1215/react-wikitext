import type { WikitextLink, WikitextRedirect } from "../ast/model";
import { decodeLinkTarget, isExternalHref } from "./url";

/** 实体、注释改变了目标长度。只记录表达式在目标字段和原始源码中的位置。 */
export const LINK_PARTS = { page: "wikitextLinkPage", fragment: "wikitextLinkFragment" } as const;
export type LinkExpression = [offset: number, start: number, end: number];

/** 偶数项是路由字面量，奇数项是未展开的原文；插件改写字段后丢弃不再匹配的区间。 */
export function dynamicLinkParts(
  source: string,
  node: WikitextLink | WikitextRedirect,
  field: keyof typeof LINK_PARTS,
): readonly string[] | undefined {
  const ranges = node.data?.[LINK_PARTS[field]];
  const value = node[field];
  if (!value || !Array.isArray(ranges) || !ranges.length) return undefined;
  const parts: string[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 3) return undefined;
    const [offset, start, end] = range;
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      offset < cursor ||
      start < 0 ||
      end <= start ||
      end > source.length ||
      offset + end - start > value.length
    )
      return undefined;
    const raw = source.slice(start, end);
    if (!value.startsWith(raw, offset)) return undefined;
    parts.push(value.slice(cursor, offset), raw);
    cursor = offset + raw.length;
  }
  parts.push(value.slice(cursor));
  return parts;
}

/** 只解码外层字面量，页名、片段和自动标签各自决定如何显示其空白。 */
export function displayLinkParts(
  parts: readonly string[],
  format?: (literal: string) => string,
): string {
  let result = "";
  for (let i = 0; i < parts.length; i += 2) {
    const literal = decodeLinkTarget(parts[i]!);
    result += (format ? format(literal) : literal) + (parts[i + 1] ?? "");
  }
  return result;
}

/** 站点校验和显示标题前会移除双向控制符，并折叠下划线和指定空白。路由保留原始拼写。 */
export function titleLiteral(value: string): string {
  return value
    .replace(/[\u200E\u200F\u202A-\u202E]+/gu, "")
    .replace(/[ _\u00A0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu, " ");
}

/** 解码并规范空白后仍像转义或实体的页名无法稳定往返。片段不受此限制。 */
export const INVALID_TITLE_TEXT =
  /[\p{Cc}[\]{}<>|]|%[\da-fA-F]{2}|&(?:[\da-zA-Z]|\P{ASCII})+;|~~~/u;
export const RELATIVE_TITLE_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/u;

/** 空目标禁用导航。缺失或无效目标沿用所在容器的默认行为。 */
export function fileLinkRequest(
  value: string | undefined,
): Pick<WikitextLink, "kind" | "target" | "page" | "fragment"> | undefined | null {
  if (value === undefined) return undefined;
  if (value === "") return null;
  if (value.startsWith("//") || isExternalHref(value)) return { kind: "external", target: value };
  const target = decodeLinkTarget(value).replace(/^:/u, "");
  const hash = target.indexOf("#");
  const page = hash < 0 ? target : target.slice(0, hash);
  const fragment = hash < 0 ? "" : target.slice(hash + 1);
  const title = titleLiteral(page);
  if (target.startsWith(":") || INVALID_TITLE_TEXT.test(title)) return undefined;
  const normalized = title.trim();
  if ((!normalized && !fragment) || RELATIVE_TITLE_SEGMENT.test(normalized)) return undefined;
  return {
    kind: "internal",
    target,
    ...(page ? { page } : {}),
    ...(fragment ? { fragment } : {}),
  };
}
