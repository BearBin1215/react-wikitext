import type { Root } from "hast";
import { isWikitextDiagnostic } from "../ast/diagnostic";
import { WikitextError } from "../ast/errors";
import { isResolvedParseLimits } from "../ast/limits";
import { validateSourceGraph } from "../ast/sourceGraph/validate";
import type { WikitextSourceGraph } from "../ast/sourceGraph/types";
import { hastBudgetViolation } from "./budget";
import { finalizeHast } from "./finalize";
import { sanitizeHast } from "./sanitize";
import { TOC_AUTO_MIN_HEADINGS } from "./toc";
import {
  AST_SCHEMA_VERSION,
  RENDER_SCHEMA_VERSION,
  isWikitextParentNode,
  type WikitextDiagnostic,
  type WikitextHeadingIdStrategy,
  type WikitextHeadingInfo,
  type WikitextRenderSnapshot,
  type WikitextRenderMeta,
  type WikitextResolvedPolicy,
  type WikitextRoot,
} from "../ast/model";
import { REFERENCE_LABEL_DEFAULTS, WIKITEXT_LABEL_KEYS, type WikitextLabels } from "../ast/labels";
import { isRecord, isStringArray } from "../shared/guards";

/**
 * 可序列化的渲染快照，带有 schema 版本。
 *
 * 字段与 {@link WikitextRenderSnapshot} 一一对应，仅把身份字段放宽为字符串。
 */
export interface SerializedWikitextRenderSnapshot {
  readonly kind: "render";
  readonly astSchemaVersion: typeof AST_SCHEMA_VERSION;
  readonly renderSchemaVersion: typeof RENDER_SCHEMA_VERSION;
  readonly id: string;
  readonly activeSourceId: string;
  readonly graph: WikitextSourceGraph;
  readonly source: string;
  readonly ast: WikitextRoot;
  readonly hast: Root;
  /** 派生数据：恢复时会按 HAST 重新计算，写入是为了便于检查。 */
  readonly headings: readonly WikitextHeadingInfo[];
  readonly meta: WikitextRenderMeta;
  readonly diagnostics: readonly WikitextDiagnostic[];
}

/**
 * 给渲染快照补上 schema 版本，并返回与输入分离的深拷贝。
 * 序列化结果是普通数据，修改它不会影响原始快照。
 * @param document 准备阶段的结果。
 */
export function serializeWikitextRenderSnapshot(
  document: WikitextRenderSnapshot,
): SerializedWikitextRenderSnapshot {
  const snapshot = structuredClone(document);
  return {
    kind: "render",
    astSchemaVersion: AST_SCHEMA_VERSION,
    renderSchemaVersion: RENDER_SCHEMA_VERSION,
    id: snapshot.id,
    activeSourceId: snapshot.activeSourceId,
    graph: snapshot.graph,
    source: snapshot.source,
    ast: snapshot.ast,
    hast: snapshot.hast,
    headings: snapshot.headings,
    meta: snapshot.meta,
    diagnostics: snapshot.diagnostics,
  };
}

const HEADING_ID_STRATEGIES: ReadonlySet<string> = new Set<WikitextHeadingIdStrategy>([
  "instance",
  "mediawiki",
  "none",
]);
const POLICY_KEYS = [
  "allowRelativeLinks",
  "allowRelativeImages",
  "allowPluginImages",
  "allowSourceImages",
  "externalLinkTarget",
  "extraTags",
  "stripTags",
] as const;
const POLICY_BOOLEANS = [
  "allowRelativeLinks",
  "allowRelativeImages",
  "allowPluginImages",
  "allowSourceImages",
] as const;
const POLICY_LISTS = ["extraTags", "stripTags"] as const;

function invalid(message: string): never {
  throw new WikitextError("INVALID_DOCUMENT", message);
}

function assertPolicy(value: unknown): asserts value is WikitextResolvedPolicy {
  if (!isRecord(value)) {
    invalid("Render document policy is invalid.");
  }
  for (const key of POLICY_KEYS) {
    if (value[key] === undefined) {
      invalid(`Render document policy is missing "${key}".`);
    }
  }
  for (const key of POLICY_BOOLEANS) {
    if (typeof value[key] !== "boolean") {
      invalid(`Render document policy "${key}" is not a boolean.`);
    }
  }
  const target = value.externalLinkTarget;
  if (target !== null && target !== "_blank" && target !== "_self") {
    invalid('Render document policy "externalLinkTarget" is invalid.');
  }
  for (const key of POLICY_LISTS) {
    if (!isStringArray(value[key])) {
      invalid(`Render document policy "${key}" is not a string array.`);
    }
  }
}

function assertLabels(value: unknown): asserts value is WikitextLabels {
  if (!isRecord(value)) {
    invalid("Render document labels are invalid.");
  }
  for (const key of WIKITEXT_LABEL_KEYS) {
    if (typeof value[key] !== "string") {
      invalid(`Render document label "${key}" is not a string.`);
    }
  }
}

function assertHeadings(value: unknown): void {
  if (!Array.isArray(value)) {
    invalid("Render document headings are invalid.");
  }
  for (const entry of value as unknown[]) {
    if (!isRecord(entry)) {
      invalid("Render document headings are invalid.");
    }
    if (
      typeof entry.nodeId !== "string" ||
      typeof entry.level !== "number" ||
      typeof entry.text !== "string" ||
      (entry.id !== undefined && typeof entry.id !== "string")
    ) {
      invalid("Render document headings are invalid.");
    }
  }
}

function assertDiagnostics(value: unknown): void {
  if (!Array.isArray(value)) {
    invalid("Render document diagnostics are invalid.");
  }
  for (const entry of value as unknown[]) {
    if (!isWikitextDiagnostic(entry)) {
      invalid("Render document diagnostics are invalid.");
    }
  }
}

function assertMeta(value: unknown): asserts value is WikitextRenderMeta {
  if (!isRecord(value)) {
    invalid("Render document meta is invalid.");
  }
  if (
    value.astSchemaVersion !== AST_SCHEMA_VERSION ||
    value.renderSchemaVersion !== RENDER_SCHEMA_VERSION
  ) {
    invalid("Unsupported render document schema version.");
  }
  if (
    typeof value.parser !== "string" ||
    typeof value.parserVersion !== "string" ||
    typeof value.sourceNormalized !== "boolean" ||
    typeof value.originalLength !== "number" ||
    (value.pageName !== undefined && typeof value.pageName !== "string")
  ) {
    invalid("Render document meta is invalid.");
  }
  if (!isResolvedParseLimits(value.limits)) {
    invalid('Render document meta "limits" is invalid.');
  }
  if (
    typeof value.headingIdStrategy !== "string" ||
    !HEADING_ID_STRATEGIES.has(value.headingIdStrategy)
  ) {
    invalid('Render document meta "headingIdStrategy" is invalid.');
  }
  assertPolicy(value.policy);
  assertLabels(value.labels);
  if (!isStringArray(value.authorizedImages)) {
    invalid('Render document meta "authorizedImages" is not a string array.');
  }
}

/**
 * 校验序列化的渲染快照。
 *
 * 快照内的 `policy`、`labels` 与 `authorizedImages` 属于**可信边界**：它们由库在准备阶段生成，
 * 恢复时会按快照内的 policy 重新清洗，以重建引用 id、目录与标题锚点等派生结构，
 * 而不是把任意第三方 HAST 变成可信内容。不要用它处理不可信输入。
 * @param value 来自 `serializeWikitextRenderSnapshot` 或等价结构的数据。
 * @throws 形状、判别类型或 schema 版本不兼容时抛 `WikitextError`（`INVALID_DOCUMENT`）。
 */
export function restoreWikitextRenderSnapshot(value: unknown): WikitextRenderSnapshot {
  if (!isRecord(value)) {
    invalid("Serialized render snapshot is not an object.");
  }
  if (value.kind !== "render") {
    invalid("Serialized value is not a render snapshot.");
  }
  if (
    value.astSchemaVersion !== AST_SCHEMA_VERSION ||
    value.renderSchemaVersion !== RENDER_SCHEMA_VERSION
  ) {
    invalid("Unsupported render snapshot schema version.");
  }
  if (typeof value.source !== "string") {
    invalid("Render snapshot source is not a string.");
  }
  if (typeof value.id !== "string" || typeof value.activeSourceId !== "string") {
    invalid("Render snapshot is missing its identity.");
  }
  validateSourceGraph(value.graph);
  const graph = value.graph;
  const active = graph.sources.find((source) => source.id === value.activeSourceId);
  if (!active) {
    invalid("Render snapshot active source is not in its source graph.");
  }
  if (active.text !== value.source) {
    invalid("Render snapshot source does not match its active text source.");
  }
  const ast = value.ast;
  if (
    !isRecord(ast) ||
    ast.type !== "root" ||
    !isWikitextParentNode(ast as unknown as WikitextRoot)
  ) {
    invalid("Render document AST is invalid.");
  }
  const hast = value.hast;
  if (!isRecord(hast) || hast.type !== "root" || !Array.isArray(hast.children)) {
    invalid("Render document HAST is invalid.");
  }
  const violation = hastBudgetViolation(hast);
  if (violation) {
    invalid(violation);
  }
  // 同一 schema 的早期快照可能缺少引用文案；补齐时不修改调用方的数据。
  const meta =
    isRecord(value.meta) && isRecord(value.meta.labels)
      ? { ...value.meta, labels: { ...REFERENCE_LABEL_DEFAULTS, ...value.meta.labels } }
      : value.meta;
  assertMeta(meta);
  assertHeadings(value.headings);
  assertDiagnostics(value.diagnostics);
  const diagnostics = [...(value.diagnostics as readonly WikitextDiagnostic[])];
  const sanitized = sanitizeHast(hast as unknown as Root, meta.policy, diagnostics);
  const finalized = finalizeHast(sanitized, {
    policy: meta.policy,
    labels: meta.labels,
    headingIdStrategy: meta.headingIdStrategy,
    authorizedImages: new Set(meta.authorizedImages),
    diagnostics,
    // 快照里的目录已经生成；恢复时只重建派生结构，不重新插入目录。
    toc: "none",
    tocMinHeadings: TOC_AUTO_MIN_HEADINGS,
    tocColumns: 1,
  });
  const finalizedViolation = hastBudgetViolation(finalized.hast);
  if (finalizedViolation) {
    invalid(finalizedViolation);
  }
  return {
    kind: "render",
    id: value.id,
    activeSourceId: value.activeSourceId,
    graph,
    source: value.source,
    ast: ast as unknown as WikitextRoot,
    hast: finalized.hast,
    headings: finalized.headings,
    meta,
    diagnostics,
  };
}
