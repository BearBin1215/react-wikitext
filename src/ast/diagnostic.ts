import { isRecord } from "../shared/guards";
import { isSpanShape } from "./sourceGraph/span";
import type { WikitextSourceGraph } from "./sourceGraph/types";
import { WIKITEXT_DIAGNOSTIC_SEVERITIES, WIKITEXT_STAGES, type WikitextDiagnostic } from "./model";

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
