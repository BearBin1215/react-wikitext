import { WikitextError, WikitextExpandError, WikitextParseError } from "../errors";
import { normalizeSource } from "./normalize";
import type {
  WikitextInvocation,
  WikitextSourceGraph,
  WikitextSourceId,
  WikitextSourceSegment,
  WikitextTextSource,
} from "./types";
import { SOURCE_GRAPH_VERSION } from "./types";

/** 32 位 FNV-1a；用于从内容派生稳定身份，不用于安全用途。 */
export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(7, "0");
}

export function normalizedSourceId(key: string, revision: string): WikitextSourceId {
  return `normalized:${key}@${revision}`;
}

export function templateSourceId(
  providerKey: string,
  revision: string,
  title: string,
): WikitextSourceId {
  return `template:${providerKey}@${revision}:${title}`;
}

export function effectiveSourceId(
  providerKey: string,
  revision: string,
  title: string,
): WikitextSourceId {
  return `effective:${providerKey}@${revision}:${title}`;
}

/** 页面版本相同时，模板变更仍可能改变展开文本，因此将正文哈希计入身份。 */
export function expandedSourceId(key: string, revision: string, text: string): WikitextSourceId {
  return `expanded:${key}@${revision}:${hashText(text)}`;
}

export const DEFAULT_MAX_SOURCES = 4_096;
export const DEFAULT_MAX_SEGMENTS = 250_000;
export const DEFAULT_MAX_INVOCATION_RECORDS = 20_000;

/** 来源图构建预算；超过时由调用方使整次编译失败，不静默丢弃映射。 */
interface SourceGraphLimits {
  readonly maxSources?: number;
  readonly maxSegments?: number;
  readonly maxInvocations?: number;
}

/** 构建时只收集可序列化的数据，查询时再建立索引。 */
export interface SourceGraphBuilder {
  /** 登记文本源；相同 id 的内容必须一致，否则抛错。 */
  addSource(source: WikitextTextSource): WikitextTextSource;
  addSegment(segment: WikitextSourceSegment): void;
  addInvocation(invocation: WikitextInvocation): void;
  finalize(): WikitextSourceGraph;
}

export function sourceGraphOverflow(kind: string, limit: number): WikitextExpandError {
  return new WikitextExpandError(
    "SOURCE_GRAPH_TOO_LARGE",
    `The source graph exceeded the ${kind} limit of ${limit}.`,
  );
}

export function createSourceGraphBuilder(limits: SourceGraphLimits = {}): SourceGraphBuilder {
  const maxSources = limits.maxSources ?? DEFAULT_MAX_SOURCES;
  const maxSegments = limits.maxSegments ?? DEFAULT_MAX_SEGMENTS;
  const maxInvocations = limits.maxInvocations ?? DEFAULT_MAX_INVOCATION_RECORDS;
  const sources = new Map<WikitextSourceId, WikitextTextSource>();
  const segments: WikitextSourceSegment[] = [];
  const invocations: WikitextInvocation[] = [];

  return {
    addSource(source) {
      const existing = sources.get(source.id);
      if (existing) {
        if (existing.text !== source.text || existing.role !== source.role) {
          throw new WikitextError(
            "INVALID_DOCUMENT",
            `Source identity "${source.id}" was reused with different content.`,
          );
        }
        return existing;
      }
      if (sources.size >= maxSources) {
        throw sourceGraphOverflow("source", maxSources);
      }
      sources.set(source.id, source);
      return source;
    },
    addSegment(segment) {
      if (segments.length >= maxSegments) {
        throw sourceGraphOverflow("segment", maxSegments);
      }
      segments.push(segment);
    },
    addInvocation(invocation) {
      if (invocations.length >= maxInvocations) {
        throw sourceGraphOverflow("invocation", maxInvocations);
      }
      invocations.push(invocation);
    },
    finalize() {
      return {
        version: SOURCE_GRAPH_VERSION,
        sources: [...sources.values()],
        segments,
        invocations,
      };
    },
  };
}

/** 页面始终保留原文与 LF 文本两个源，即使文本相同或为空。 */
export function createPageGraph(
  text: string,
  { key, revision: providedRevision, title }: { key: string; revision?: string; title?: string },
  maxSourceLength: number,
  expansionLimit?: number,
) {
  const { source } = normalizeSource(text, maxSourceLength);
  const revision = providedRevision ?? hashText(text);
  const identity = { key, revision, ...(title === undefined ? {} : { title }) };
  const inputId = `input:${key}@${revision}`;
  const normalizedId = normalizedSourceId(key, revision);
  return {
    version: SOURCE_GRAPH_VERSION,
    sources: [
      { id: inputId, ...identity, role: "input", text },
      { id: normalizedId, ...identity, role: "normalized", text: source },
    ] as const,
    segments: normalizationSegments(text, inputId, normalizedId, expansionLimit),
    invocations: [],
  } satisfies WikitextSourceGraph;
}

/** 等长复制也用于保留空文本唯一的插入点。 */
export function copySourceSegment(
  fromId: WikitextSourceId,
  toId: WikitextSourceId,
  length: number,
  fromStart = 0,
  toStart = 0,
): WikitextSourceSegment {
  return {
    kind: "copy",
    from: { sourceId: fromId, start: fromStart, end: fromStart + length },
    to: { sourceId: toId, start: toStart, end: toStart + length },
    precision: "exact",
  };
}

/**
 * 将 CRLF 或 CR 归一化为 LF。CRLF 仅两端可精确对应，内部插入点没有映射。
 * 同步解析和展开分别使用解析错误和展开错误报告超限。
 */
export function normalizationSegments(
  text: string,
  fromId: WikitextSourceId,
  toId: WikitextSourceId,
  expansionLimit?: number,
): WikitextSourceSegment[] {
  let index = text.indexOf("\r");
  if (index < 0) return [copySourceSegment(fromId, toId, text.length)];
  const segments: WikitextSourceSegment[] = [];
  const limit = expansionLimit ?? DEFAULT_MAX_SEGMENTS;
  const checkSize = (): void => {
    if (segments.length < limit) return;
    if (expansionLimit !== undefined) throw sourceGraphOverflow("segment", limit);
    throw new WikitextParseError(
      "SOURCE_TOO_COMPLEX",
      `Normalization exceeds the source segment limit of ${limit}.`,
    );
  };
  let inputCursor = 0;
  let outputCursor = 0;
  const copyUntil = (end: number): void => {
    const length = end - inputCursor;
    if (!length) return;
    checkSize();
    segments.push(copySourceSegment(fromId, toId, length, inputCursor, outputCursor));
    outputCursor += length;
  };
  while (index >= 0) {
    copyUntil(index);
    checkSize();
    const width = text[index + 1] === "\n" ? 2 : 1;
    segments.push({
      kind: "normalize",
      from: { sourceId: fromId, start: index, end: index + width },
      to: { sourceId: toId, start: outputCursor, end: outputCursor + 1 },
      precision: "exact",
    });
    outputCursor++;
    inputCursor = index + width;
    index = text.indexOf("\r", inputCursor);
  }
  copyUntil(text.length);
  return segments;
}
