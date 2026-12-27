import type { Element } from "hast";
import type { TocData } from "./toc";

/** 渲染器内部元数据只保存在 HAST 中，不转换为 HTML 属性。 */
interface RenderData {
  readonly wikitextReferences?: string;
  readonly wikitextReferenceList?: boolean;
  readonly wikitextReferenceLink?: boolean;
  readonly wikitextReferenceBacklink?: boolean;
  readonly wikitextHeadingWrapper?: boolean;
  readonly wikitextUnsectioned?: boolean;
  readonly wikitextToc?: TocData;
}

export function renderData(node: Element): RenderData {
  return (node.data ?? {}) as RenderData;
}
