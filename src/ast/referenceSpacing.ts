import type { WikitextNode } from "./model";
import { isRecord } from "../core/guards";

/** 独占行的引用列表可能消失，空行计数需保留到准备阶段。 */
export interface ReferenceSpacing {
  paragraphOpen: boolean;
  pending: "none" | "open" | "break";
  blankLinesAfter: number;
  /** 后续文字处于块级边界行，空段落不能并入该行。 */
  endsAtBlock?: boolean;
}

/** 行首引用区有输出时，列表标记和同行定义分隔符仍是正文。 */
export const REFERENCE_PREFIX = "wikitextReferencePrefix";

export interface ReferencePrefix {
  readonly prefix: string;
  readonly separator?: string;
  /** 分隔符右侧属于本行的嵌套列表层数。 */
  readonly levels: number;
}

export function referencePrefix(node: WikitextNode): ReferencePrefix | undefined {
  const value = node.data?.[REFERENCE_PREFIX];
  if (!isRecord(value) || typeof value.prefix !== "string") return undefined;
  return {
    prefix: value.prefix,
    levels:
      typeof value.levels === "number" && Number.isSafeInteger(value.levels) && value.levels > 0
        ? value.levels
        : 0,
    separator: typeof value.separator === "string" ? value.separator : undefined,
  };
}

export const REFERENCE_SPACING = "wikitextReferenceSpacing";

/** 复制已校验的空行状态，供 HAST 转换消费，不修改语义树中的元数据。 */
export function referenceSpacing(node: WikitextNode): ReferenceSpacing | undefined {
  const value = node.data?.[REFERENCE_SPACING];
  return isRecord(value) &&
    typeof value.paragraphOpen === "boolean" &&
    (value.pending === "none" || value.pending === "open" || value.pending === "break") &&
    typeof value.blankLinesAfter === "number" &&
    Number.isSafeInteger(value.blankLinesAfter) &&
    value.blankLinesAfter >= 0
    ? {
        paragraphOpen: value.paragraphOpen,
        pending: value.pending,
        blankLinesAfter: value.blankLinesAfter,
        endsAtBlock: value.endsAtBlock === true,
      }
    : undefined;
}
