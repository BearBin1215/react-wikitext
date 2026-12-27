import { useMemo } from "react";
import type { WikitextCompilationStatus } from "react-wikitext/expand";
import type { WikitextParsedSnapshot } from "react-wikitext/ast";
import { flattenNodes } from "react-wikitext/query";
import type { WikitextRenderSnapshot } from "react-wikitext/hast";
import type { ParserConfigKey } from "@pg/parse/configs";

interface StatusFactsInput {
  executedInWorker: boolean;
  durationMs?: number;
  doc?: WikitextParsedSnapshot;
  prepared?: WikitextRenderSnapshot;
  expansion?: WikitextCompilationStatus;
  configKey: ParserConfigKey;
  sourceLength: number;
  maxNodeCount?: number;
  maxSourceLength: number;
}

export type StatusFacts = ReturnType<typeof useStatusFacts>;

export function useStatusFacts({ doc, prepared, expansion, ...input }: StatusFactsInput) {
  const nodeCount = useMemo(() => (doc ? flattenNodes(doc.ast).length : undefined), [doc]);
  const records = useMemo(
    () => doc?.graph.invocations.filter((call) => call.parentId === undefined) ?? [],
    [doc],
  );
  return {
    ...input,
    mode: import.meta.env.MODE === "dist" ? "dist" : "source",
    nodeCount,
    parser: doc?.meta.parser,
    parserVersion: doc?.meta.parserVersion,
    normalized: doc?.meta.sourceNormalized ?? false,
    diagnostics: prepared?.diagnostics ?? doc?.diagnostics ?? [],
    expansion,
    records,
  };
}

export function formatExecution(executedInWorker: boolean): string {
  return executedInWorker ? "Web Worker" : "主线程";
}

export function formatDuration(durationMs: number | undefined): string {
  return durationMs === undefined ? "—" : `${durationMs} ms`;
}
