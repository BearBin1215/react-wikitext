import { isRecord } from "../core/guards";
import { isResolvedParseLimits } from "../core/limits";
import { AST_SCHEMA_VERSION } from "../ast/model";

/** 解析和渲染快照共用的解析信息。展开后的活动文本长度可能不同于输入长度。 */
export function isSnapshotMeta(value: unknown, activeLength: number): boolean {
  return (
    isRecord(value) &&
    value.astSchemaVersion === AST_SCHEMA_VERSION &&
    typeof value.parser === "string" &&
    typeof value.parserVersion === "string" &&
    (value.pageName === undefined || typeof value.pageName === "string") &&
    typeof value.sourceNormalized === "boolean" &&
    typeof value.originalLength === "number" &&
    Number.isSafeInteger(value.originalLength) &&
    value.originalLength >= 0 &&
    isResolvedParseLimits(value.limits) &&
    activeLength <= value.limits.maxSourceLength
  );
}
