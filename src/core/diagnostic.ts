import { isRecord } from "./guards";
import { isSpanShape } from "./source/span";
import type { WikitextSourceGraph, WikitextSourceSpan } from "./source/types";

/**
 * 处理阶段词表；诊断与错误共用同一套取值，运行时校验也读取这里。
 * `prepare` 表示失败发生在准备阶段的整体调度层，而不是某一个具体子阶段。
 */
export const WIKITEXT_STAGES = [
  "parse",
  "expand",
  "prepare",
  "wikitext",
  "hast",
  "rehype",
  "sanitize",
  "finalize",
] as const;

/** 处理阶段名。 */
export type WikitextStage = (typeof WIKITEXT_STAGES)[number];

/** 诊断级别词表；序列化校验与类型共用。 */
export const WIKITEXT_DIAGNOSTIC_SEVERITIES = ["error", "warning", "info"] as const;

/** 诊断级别。 */
export type WikitextDiagnosticSeverity = (typeof WIKITEXT_DIAGNOSTIC_SEVERITIES)[number];

/**
 * 库内固定诊断码词表；与错误码分开，宿主可以稳定匹配。
 * 插件通过 VFile 产生消息时可以使用自定义 rule id，因此联合类型额外允许自定义字符串。
 */
export type KnownWikitextDiagnosticCode =
  | "UNKNOWN_NODE"
  | "EXTENSION_UNSUPPORTED"
  | "NESTED_TABLE_UNSUPPORTED"
  | "TABLE_FILLER_BUDGET_EXCEEDED"
  | "FILE_PLACEHOLDER"
  | "BEHAVIOR_SWITCH_IGNORED"
  | "BLOCKED_HTML"
  | "UNAUTHORIZED_IMAGE"
  | "STYLE_DECLARATION_DROPPED"
  | "REFERENCE_DUPLICATE_DEFINITION"
  | "REFERENCE_MISSING_CONTENT"
  | "REFERENCE_INVALID"
  | "REFERENCE_INVALID_DEFINITION"
  | "UNSUPPORTED_CALL"
  | "UNRESOLVED_DEPENDENCY"
  | "TEMPLATE_NOT_FOUND"
  | "TEMPLATE_LOOP"
  | "TEMPLATE_RESOLVE_FAILED"
  | "TEMPLATE_PARSE_FAILED"
  | "DEPTH_BUDGET_EXCEEDED"
  | "INVOCATION_BUDGET_EXCEEDED"
  | "LENGTH_BUDGET_EXCEEDED"
  | "EXPRESSION_ERROR"
  | "FINAL_PARSE_FALLBACK"
  | "UNCLOSED_CALL"
  | "SOURCE_GRAPH_BUDGET_EXCEEDED"
  | "TEMPLATE_BUDGET_EXCEEDED";

/** 诊断码；已知词表之外允许插件自定义 rule id。 */
export type WikitextDiagnosticCode = KnownWikitextDiagnosticCode | (string & {});

/** 诊断的附带位置；主位置仍是 `location`，这里只补充相关来源。 */
export interface WikitextRelatedLocation {
  /** 相关来源的范围。 */
  readonly location: WikitextSourceSpan;
  /** 说明该位置与主位置的关系。 */
  readonly message: string;
  /** 产生该位置的阶段；省略时与主诊断相同。 */
  readonly stage?: WikitextStage;
}

/** 管线产生的诊断信息，用于定位解析、转换或清洗问题。 */
export interface WikitextDiagnostic {
  /** 诊断码；已知词表见 {@link KnownWikitextDiagnosticCode}，插件也可提供自定义 rule id。 */
  readonly code: WikitextDiagnosticCode;
  /** 产生诊断的处理阶段。 */
  readonly stage: WikitextStage;
  /** 严重程度；呈现方式由宿主决定。 */
  readonly severity: WikitextDiagnosticSeverity;
  /** 面向开发者的说明文本；不适合直接展示给最终用户。 */
  readonly message: string;
  /** 主位置：真实失败位置所在的文本源与范围。 */
  readonly location?: WikitextSourceSpan;
  /** 相关位置；页面调用位置、模板原文等补充信息。 */
  readonly related?: readonly WikitextRelatedLocation[];
  /** 失败涉及的调用；与来源图中的调用记录对应。 */
  readonly invocationId?: string;
  /** 失败涉及的模板标题；展开阶段诊断提供。 */
  readonly templateTitle?: string;
  /** 同一诊断码在该次编译中出现的次数；只有全局摘要诊断提供。 */
  readonly count?: number;
  /** 产生诊断的规则或插件标识。 */
  readonly rule?: string;
}

const DIAGNOSTIC_STAGES: ReadonlySet<string> = new Set(WIKITEXT_STAGES);
const DIAGNOSTIC_SEVERITIES: ReadonlySet<string> = new Set(WIKITEXT_DIAGNOSTIC_SEVERITIES);

function isStage(value: unknown): boolean {
  return typeof value === "string" && DIAGNOSTIC_STAGES.has(value);
}

/** 回退诊断可指向未采用的展开文本，主位置和相关位置均按各自的文本源校验。 */
export function isDiagnosticList(
  value: unknown,
  graph: WikitextSourceGraph,
): value is readonly WikitextDiagnostic[] {
  if (!Array.isArray(value)) return false;
  let lengths: Map<string, number> | undefined;
  let invocations: Set<string> | undefined;
  function hasLocation(span: unknown): boolean {
    if (!isSpanShape(span)) return false;
    lengths ??= new Map(graph.sources.map((source) => [source.id, source.text.length]));
    return span.end <= (lengths.get(span.sourceId) ?? -1);
  }
  for (const item of value as unknown[]) {
    if (
      !isRecord(item) ||
      typeof item.code !== "string" ||
      typeof item.message !== "string" ||
      !isStage(item.stage) ||
      typeof item.severity !== "string" ||
      !DIAGNOSTIC_SEVERITIES.has(item.severity) ||
      (item.location !== undefined && !hasLocation(item.location)) ||
      (item.rule !== undefined && typeof item.rule !== "string") ||
      (item.templateTitle !== undefined && typeof item.templateTitle !== "string") ||
      (item.count !== undefined &&
        (typeof item.count !== "number" || !Number.isSafeInteger(item.count) || item.count < 0))
    )
      return false;
    if (item.invocationId !== undefined) {
      invocations ??= new Set(graph.invocations.map((call) => call.id));
      if (typeof item.invocationId !== "string" || !invocations.has(item.invocationId))
        return false;
    }
    if (item.related === undefined) continue;
    if (!Array.isArray(item.related)) return false;
    for (const entry of item.related as unknown[]) {
      if (
        !isRecord(entry) ||
        !hasLocation(entry.location) ||
        typeof entry.message !== "string" ||
        (entry.stage !== undefined && !isStage(entry.stage))
      )
        return false;
    }
  }
  return true;
}
