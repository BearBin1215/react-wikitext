import type { WikitextLink, WikitextRedirect } from "./model";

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
