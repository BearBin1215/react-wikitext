import { cloneTreeData, descendantsFirst } from "./clone";
import { validateSemanticTree } from "./validateSemantic";
import { validateSyntaxTree } from "./validateSyntax";
import { isDiagnosticList } from "./diagnostic";
import { WikitextError } from "./errors";
import { isSnapshotMeta } from "./validateMeta";
import { enableQueryCache } from "./nodeIndex";
import {
  AST_SCHEMA_VERSION,
  SYNTAX_SCHEMA_VERSION,
  type WikitextDiagnostic,
  type WikitextParsedMeta,
  type WikitextParsedSnapshot,
  type WikitextRoot,
  type WikitextSyntaxRoot,
} from "./model";
import { validateSourceGraph } from "./sourceGraph/validate";
import type { WikitextSourceGraph } from "./sourceGraph/types";

/**
 * 可序列化的解析快照，带有 schema 版本与判别类型。
 *
 * 字段与 {@link WikitextParsedSnapshot} 一一对应，仅把身份字段放宽为字符串。
 */
export interface SerializedWikitextParsedSnapshot {
  readonly kind: "parsed";
  readonly astSchemaVersion: typeof AST_SCHEMA_VERSION;
  readonly syntaxSchemaVersion?: typeof SYNTAX_SCHEMA_VERSION;
  readonly id: string;
  readonly activeSourceId: string;
  readonly graph: WikitextSourceGraph;
  readonly source: string;
  readonly ast: WikitextRoot;
  readonly syntax?: WikitextSyntaxRoot;
  readonly meta: WikitextParsedMeta;
  readonly diagnostics: readonly WikitextDiagnostic[];
}

/**
 * 给解析快照补上 schema 版本，并返回与输入分离的深拷贝。
 * 序列化结果是普通数据，修改它不会影响原始快照。
 * @param snapshot 解析结果。
 */
export function serializeWikitextSnapshot(
  snapshot: WikitextParsedSnapshot,
): SerializedWikitextParsedSnapshot {
  const syntaxOrder = snapshot.syntax
    ? descendantsFirst([snapshot.syntax], snapshot.meta.limits.maxSyntaxNodes)
    : undefined;
  const copy = cloneTreeData(snapshot, [snapshot.ast], syntaxOrder);
  return {
    kind: "parsed",
    astSchemaVersion: AST_SCHEMA_VERSION,
    ...(copy.syntax ? { syntaxSchemaVersion: SYNTAX_SCHEMA_VERSION } : {}),
    id: copy.id,
    activeSourceId: copy.activeSourceId,
    graph: copy.graph,
    source: copy.source,
    ...(copy.syntax ? { syntax: copy.syntax } : {}),
    ast: copy.ast,
    meta: copy.meta,
    diagnostics: copy.diagnostics,
  };
}

/**
 * 校验并恢复解析快照；结构或版本不对时抛出 `WikitextError`。
 * @param value 来自 `serializeWikitextSnapshot` 或等价结构的数据。
 * @throws 形状、判别类型或 schema 版本不兼容时抛 `WikitextError`（`INVALID_DOCUMENT`）。
 */
export function restoreWikitextSnapshot(value: unknown): WikitextParsedSnapshot {
  if (!value || typeof value !== "object") {
    throw new WikitextError("INVALID_DOCUMENT", "Serialized snapshot is not an object.");
  }
  const candidate = value as Partial<SerializedWikitextParsedSnapshot>;
  if (candidate.kind !== "parsed") {
    throw new WikitextError(
      "INVALID_DOCUMENT",
      "Serialized value is not a parsed snapshot; use the render snapshot restorer instead.",
    );
  }
  if (candidate.astSchemaVersion !== AST_SCHEMA_VERSION) {
    throw new WikitextError(
      "INVALID_DOCUMENT",
      `Unsupported AST schema version: ${String(candidate.astSchemaVersion)}.`,
    );
  }
  if (typeof candidate.source !== "string") {
    throw new WikitextError("INVALID_DOCUMENT", "Serialized snapshot source is not a string.");
  }
  if (typeof candidate.id !== "string" || typeof candidate.activeSourceId !== "string") {
    throw new WikitextError("INVALID_DOCUMENT", "Serialized snapshot is missing its identity.");
  }
  validateSourceGraph(candidate.graph);
  const graph = candidate.graph;
  const active = graph.sources.find((source) => source.id === candidate.activeSourceId);
  if (!active) {
    throw new WikitextError(
      "INVALID_DOCUMENT",
      "Serialized snapshot active source is not in its source graph.",
    );
  }
  if (active.text !== candidate.source) {
    throw new WikitextError(
      "INVALID_DOCUMENT",
      "Serialized snapshot source does not match its active text source.",
    );
  }
  const meta = candidate.meta;
  if (!meta || !isSnapshotMeta(meta, active.text.length)) {
    throw new WikitextError("INVALID_DOCUMENT", "Serialized snapshot meta is invalid.");
  }
  validateSemanticTree(candidate.ast, graph, "snapshot", meta.limits);
  if (
    meta.retainSyntax !== (candidate.syntax !== undefined) ||
    meta.syntaxSchemaVersion !== candidate.syntaxSchemaVersion
  ) {
    throw new WikitextError(
      "INVALID_DOCUMENT",
      "Serialized syntax metadata does not match the snapshot.",
    );
  }
  if (candidate.syntax !== undefined) {
    if (candidate.syntaxSchemaVersion !== SYNTAX_SCHEMA_VERSION) {
      throw new WikitextError(
        "INVALID_DOCUMENT",
        `Unsupported syntax schema version: ${String(candidate.syntaxSchemaVersion)}.`,
      );
    }
    try {
      validateSyntaxTree(candidate.syntax, candidate.source, meta.limits);
    } catch (cause) {
      throw new WikitextError("INVALID_DOCUMENT", "Serialized syntax tree is invalid.", { cause });
    }
  } else if (candidate.syntaxSchemaVersion !== undefined) {
    throw new WikitextError(
      "INVALID_DOCUMENT",
      "Serialized snapshot has a syntax schema version without a syntax tree.",
    );
  }
  const diagnostics = candidate.diagnostics === undefined ? [] : candidate.diagnostics;
  if (!isDiagnosticList(diagnostics, graph)) {
    throw new WikitextError("INVALID_DOCUMENT", "Serialized snapshot diagnostics are invalid.");
  }
  enableQueryCache(candidate.ast);
  return {
    kind: "parsed",
    id: candidate.id,
    activeSourceId: candidate.activeSourceId,
    graph,
    source: candidate.source,
    ast: candidate.ast,
    ...(candidate.syntax ? { syntax: candidate.syntax } : {}),
    meta,
    diagnostics,
  };
}
