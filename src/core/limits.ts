import { WikitextParseError } from "./errors";
import { DEFAULT_MAX_SOURCE_LENGTH } from "./source/normalize";

/** 默认源码语法树的节点数上限。 */
const DEFAULT_MAX_SYNTAX_NODES = 50_000;
/** 默认语义树的节点数上限。 */
const DEFAULT_MAX_SEMANTIC_NODES = 50_000;
/** 语法树与语义树的默认嵌套深度上限。 */
const DEFAULT_MAX_DEPTH = 1_000;

/** 合并后生效的解析预算。 */
export interface ResolvedParseLimits {
  /** 归一化后的源码长度上限。 */
  readonly maxSourceLength: number;
  /** 源码语法树的节点数上限。 */
  readonly maxSyntaxNodes: number;
  /** 语义树的节点数上限。 */
  readonly maxSemanticNodes: number;
  /** 语法树与语义树的嵌套深度上限。 */
  readonly maxDepth: number;
}

function isLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function readLimit(value: number | undefined, name: string, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!isLimit(value)) {
    throw new WikitextParseError(
      "INVALID_CONFIG",
      `Parse option "${name}" must be a positive safe integer.`,
    );
  }
  return value;
}

/** 恢复快照时要求预算完整，缺失的字段不能用默认值补齐。 */
export function isResolvedParseLimits(value: unknown): value is ResolvedParseLimits {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<ResolvedParseLimits>;
  return (
    isLimit(candidate.maxSourceLength) &&
    isLimit(candidate.maxSyntaxNodes) &&
    isLimit(candidate.maxSemanticNodes) &&
    isLimit(candidate.maxDepth)
  );
}

/** 逐层校验解析预算，后层仅覆盖显式指定的字段。 */
export function resolveParseLimits(
  ...layers: readonly Partial<ResolvedParseLimits>[]
): ResolvedParseLimits {
  let maxSourceLength: number = DEFAULT_MAX_SOURCE_LENGTH;
  let maxSyntaxNodes: number = DEFAULT_MAX_SYNTAX_NODES;
  let maxSemanticNodes: number = DEFAULT_MAX_SEMANTIC_NODES;
  let maxDepth: number = DEFAULT_MAX_DEPTH;
  for (const layer of layers) {
    maxSourceLength = readLimit(layer.maxSourceLength, "maxSourceLength", maxSourceLength);
    maxSyntaxNodes = readLimit(layer.maxSyntaxNodes, "maxSyntaxNodes", maxSyntaxNodes);
    maxSemanticNodes = readLimit(layer.maxSemanticNodes, "maxSemanticNodes", maxSemanticNodes);
    maxDepth = readLimit(layer.maxDepth, "maxDepth", maxDepth);
  }
  return { maxSourceLength, maxSyntaxNodes, maxSemanticNodes, maxDepth };
}

/** 准备阶段校验插件工作树的语义节点固定预算。 */
export const PREPARE_MAX_SEMANTIC_NODES = DEFAULT_MAX_SEMANTIC_NODES;
/** 准备阶段校验插件工作树的嵌套深度固定预算。 */
export const PREPARE_MAX_DEPTH = DEFAULT_MAX_DEPTH;
/** 渲染快照（prepare 产物与 restore 输入）共用的 HAST 节点固定预算。 */
export const RENDER_MAX_HAST_NODES = DEFAULT_MAX_SEMANTIC_NODES;
/** 渲染快照（prepare 产物与 restore 输入）共用的 HAST 嵌套深度固定预算。 */
export const RENDER_MAX_HAST_DEPTH = DEFAULT_MAX_DEPTH;
