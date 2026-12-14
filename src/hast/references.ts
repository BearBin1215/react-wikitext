import type { Element } from "hast";
import { renderData } from "./metadata";

/** 响应式容器和直接输出的 `ol` 都用引用区元数据识别，源码 HTML 无法注入。 */
export function isReferenceSection(node: Element): boolean {
  return typeof renderData(node).wikitextReferences === "string";
}

/** MediaWiki 1.43 引用区外层容器与多列 class。 */
export const REFERENCE_WRAP_CLASS = "mw-references-wrap";
export const REFERENCE_COLUMNS_CLASS = "mw-references-columns";
/** MediaWiki 1.43 引用条目的回链与正文容器 class。 */
export const REFERENCE_MW_BACKLINK_CLASS = "mw-cite-backlink";
export const REFERENCE_TEXT_CLASS = "reference-text";

/** 引用分组名；空分组使用默认组。 */
export function referenceGroupName(group: string | undefined): string {
  return (group ?? "").trim();
}

/** 引用锚点所需的稳定字段；与 Cite 1.43 的 key/name 规则一致。 */
interface ReferenceAnchor {
  /** 全文档范围的自增 key；命名引用首次出现时分配。 */
  readonly key: number;
  /** 命名引用的 name；匿名引用没有。 */
  readonly name?: string;
}

function nameSegment(name: string | undefined): string | undefined {
  const normalized = (name ?? "").trim().replace(/[_\s]+/gu, "_");
  return normalized || undefined;
}

/** 引用条目 id；无编号续文只使用名称，普通脚注同时包含全局 key。 */
export function referenceNoteId(anchor: { readonly name: string }): string;
export function referenceNoteId(anchor: ReferenceAnchor): string;
export function referenceNoteId(anchor: { readonly name?: string; readonly key?: number }): string {
  const name = nameSegment(anchor.name);
  return name
    ? `cite_note-${name}${anchor.key === undefined ? "" : `-${anchor.key}`}`
    : `cite_note-${anchor.key}`;
}

/** 正文中引用上标的 id；命名引用带出现序号，匿名引用只使用 key。 */
export function referenceSupId(anchor: ReferenceAnchor, occurrence: number): string {
  const name = nameSegment(anchor.name);
  if (!name) {
    return `cite_ref-${anchor.key}`;
  }
  return `cite_ref-${name}_${anchor.key}-${Math.max(occurrence - 1, 0)}`.replace(/_+/gu, "_");
}
