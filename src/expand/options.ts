import { WikitextExpandError } from "../core/errors";
import type { ResolvedParseLimits } from "../core/limits";
import type { WikitextCompileBudget } from "./types";

const DEFAULT_MAX_DEPTH = 40;
const DEFAULT_MAX_INVOCATIONS = 1_000;
const DEFAULT_MAX_TEMPLATES = 5_000;

/** 一次编译生效的预算；已按解析上限收敛。 */
interface ResolvedBudgets {
  readonly maxDepth: number;
  readonly maxInvocations: number;
  readonly maxExpandedLength: number;
  readonly maxTemplates: number;
}

export function invalid(message: string): never {
  throw new WikitextExpandError("INVALID_EXPAND_OPTIONS", message);
}

export function integerOption(
  value: unknown,
  name: string,
  fallback: number,
  minimum: 0 | 1 = 1,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    invalid(`${name} must be a ${minimum ? "positive" : "non-negative"} safe integer.`);
  }
  return value;
}

/** 解析预算的缓存键；同一组预算可以复用页面语法程序。 */
export function limitsKey(limits: ResolvedParseLimits): string {
  return `${limits.maxSourceLength}:${limits.maxSyntaxNodes}:${limits.maxSemanticNodes}:${limits.maxDepth}`;
}

export function resolveBudgets(
  limits: ResolvedParseLimits,
  budget: WikitextCompileBudget,
): ResolvedBudgets {
  const maxExpandedLength = integerOption(
    budget.maxExpandedLength,
    "budget.maxExpandedLength",
    limits.maxSourceLength,
    0,
  );
  return {
    maxDepth: integerOption(budget.maxDepth, "budget.maxDepth", DEFAULT_MAX_DEPTH),
    maxInvocations: integerOption(
      budget.maxInvocations,
      "budget.maxInvocations",
      DEFAULT_MAX_INVOCATIONS,
      0,
    ),
    // 展开长度不能高于最终解析能接受的长度，否则最终解析必然失败。
    maxExpandedLength: Math.min(maxExpandedLength, limits.maxSourceLength),
    maxTemplates: integerOption(budget.maxTemplates, "budget.maxTemplates", DEFAULT_MAX_TEMPLATES),
  };
}
