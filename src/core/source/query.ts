import { WikitextError } from "../errors";
import { createLineIndex, type LineIndex } from "./position";
import { isSpanWithin } from "./span";
import { projectRange, route, type SegmentIndex, type Overlap } from "./relations";
import type {
  WikitextMapOptions,
  WikitextMappingMatch,
  WikitextMappingResult,
  WikitextSourceGraph,
  WikitextSourceId,
  WikitextSourcePosition,
  WikitextSourceSpan,
  WikitextTextSource,
} from "./types";

const DEFAULT_MATCH_LIMIT = 64;

interface SourceIndex {
  readonly sources: ReadonlyMap<WikitextSourceId, WikitextTextSource>;
  readonly lines: Map<WikitextSourceId, LineIndex>;
}

const indexCache = new WeakMap<WikitextSourceGraph, SourceIndex>();

function indexOf(graph: WikitextSourceGraph): SourceIndex {
  const cached = indexCache.get(graph);
  if (cached) return cached;
  const sources = new Map<WikitextSourceId, WikitextTextSource>();
  for (const source of graph.sources) {
    sources.set(source.id, source);
  }
  const built: SourceIndex = { sources, lines: new Map() };
  indexCache.set(graph, built);
  return built;
}

function lineIndexOf(index: SourceIndex, source: WikitextTextSource): LineIndex {
  const cached = index.lines.get(source.id);
  if (cached) {
    return cached;
  }
  const built = createLineIndex(source.text);
  index.lines.set(source.id, built);
  return built;
}

/** 读取文本源；未知 id 返回 undefined。 */
export function findSource(
  graph: WikitextSourceGraph,
  id: WikitextSourceId,
): WikitextTextSource | undefined {
  return indexOf(graph).sources.get(id);
}

/** 按角色读取第一个文本源。 */
export function findSourceByRole(
  graph: WikitextSourceGraph,
  role: WikitextTextSource["role"],
): WikitextTextSource | undefined {
  return graph.sources.find((source) => source.role === role);
}

function assertSpan(index: SourceIndex, span: WikitextSourceSpan): WikitextTextSource {
  const source = index.sources.get(span.sourceId);
  if (!source) {
    throw new WikitextError("INVALID_DOCUMENT", `Unknown source "${span.sourceId}".`);
  }
  if (!isSpanWithin(span, source.text.length)) {
    throw new WikitextError(
      "INVALID_DOCUMENT",
      `Span ${span.start}-${span.end} is outside source "${span.sourceId}".`,
    );
  }
  return source;
}

/**
 * 计算范围在所属文本源中的行列坐标。
 * @param graph 来源图。
 * @param span 目标范围。
 * @throws 范围的源不存在或越界时抛 `WikitextError`（`INVALID_DOCUMENT`）。
 */
export function getSourcePosition(
  graph: WikitextSourceGraph,
  span: WikitextSourceSpan,
): WikitextSourcePosition {
  const index = indexOf(graph);
  const source = assertSpan(index, span);
  const lines = lineIndexOf(index, source);
  return { start: lines.point(span.start), end: lines.point(span.end) };
}

/** 读取范围内的源码文本；范围非法时返回空字符串。 */
export function getSpanText(graph: WikitextSourceGraph, span: WikitextSourceSpan): string {
  const source = findSource(graph, span.sourceId);
  if (!source || !isSpanWithin(span, source.text.length)) {
    return "";
  }
  return source.text.slice(span.start, span.end);
}

function advance(
  current: WikitextMappingMatch,
  { segment, to, start, end }: Overlap,
): WikitextMappingMatch {
  const exact = segment.precision === "exact";
  const invocationId = segment.invocationId ?? current.invocationId;
  const occurrenceId = segment.occurrenceId ?? current.occurrenceId;
  return {
    from:
      current.precision === "exact"
        ? (projectRange(start, end, current.to, current.from) ?? current.from)
        : current.from,
    to,
    precision: exact ? current.precision : "enclosing-invocation",
    ...(invocationId === undefined ? {} : { invocationId }),
    ...(occurrenceId === undefined ? {} : { occurrenceId }),
  };
}

/** 每一步只用调用关系补全精确片段之间的缺口，避免通过外层调用关联到无关模板。 */
function* projectStep(
  index: SegmentIndex,
  current: WikitextMappingMatch,
  includeCoarse: boolean,
): Generator<WikitextMappingMatch> {
  const span = current.to;
  const point = span.start === span.end;
  if (point || current.precision === "enclosing-invocation") {
    const to = index.continuousSpan(span);
    if (to) {
      yield { ...current, to };
      return;
    }
  }
  const gaps: WikitextSourceSpan[] = [];
  let cursor = span.start;
  let hasCoarse = false;
  let exactPoint = false;
  for (const overlap of index.overlaps(span)) {
    const { segment, start, end } = overlap;
    if (segment.precision !== "exact") {
      hasCoarse = true;
      continue;
    }
    if (includeCoarse && start > cursor)
      gaps.push({ sourceId: span.sourceId, start: cursor, end: start });
    cursor = Math.max(cursor, end);
    if (point) exactPoint = true;
    yield advance(current, overlap);
  }
  if (!includeCoarse || !hasCoarse) return;
  if (cursor < span.end || point)
    gaps.push({ sourceId: span.sourceId, start: cursor, end: span.end });
  for (const gap of gaps) {
    for (const overlap of index.overlaps(gap)) {
      if (overlap.segment.precision === "exact") continue;
      // 精确边界优先于包含它的整段调用。同一位置的空调用仍有独立身份。
      if (exactPoint && overlap.from.start !== overlap.from.end) continue;
      yield advance(current, overlap);
    }
  }
}

/** 只按需展开下一步的匹配。重复实参沿不同输出位置分别投影。 */
function* mappings(
  path: readonly SegmentIndex[],
  span: WikitextSourceSpan,
  includeCoarse: boolean,
) {
  const initial: WikitextMappingMatch = { from: span, to: span, precision: "exact" };
  if (!path.length) {
    yield initial;
    return;
  }
  const stack = [projectStep(path[0]!, initial, includeCoarse)];
  while (stack.length) {
    const step = stack.at(-1)!.next();
    if (step.done) stack.pop();
    else if (stack.length === path.length) yield step.value;
    else stack.push(projectStep(path[stack.length]!, step.value, includeCoarse));
  }
}

/** 批量投影到选区所在的文本源。每个来源只寻路一次，调用方按需读取匹配。 */
export function createSpanProjector(
  graph: WikitextSourceGraph,
  selection: WikitextSourceSpan,
  includeCoarse: boolean,
) {
  assertSpan(indexOf(graph), selection);
  const paths = new Map<WikitextSourceId, readonly SegmentIndex[] | undefined>();
  return ({ sourceId, start, end }: WikitextSourceSpan): Iterable<WikitextMappingMatch> => {
    if (!paths.has(sourceId)) paths.set(sourceId, route(graph, sourceId, selection.sourceId));
    const path = paths.get(sourceId);
    return path ? mappings(path, { sourceId, start, end }, includeCoarse) : [];
  };
}

/**
 * 把范围投影到目标文本源。可证明边界对应时返回 exact，包括整段换行归一化。
 * 经过调用的关联只精确到调用。保留同一实参的多次出现，按目标源码顺序返回。
 * @throws 文本源不存在或输入范围越界时抛 WikitextError（INVALID_DOCUMENT）。
 */
export function mapSourceSpan(
  graph: WikitextSourceGraph,
  span: WikitextSourceSpan,
  options: WikitextMapOptions = {},
): WikitextMappingResult {
  const index = indexOf(graph);
  assertSpan(index, span);
  const target = options.targetSourceId ?? findSourceByRole(graph, "input")?.id ?? span.sourceId;
  if (!index.sources.has(target)) {
    throw new WikitextError("INVALID_DOCUMENT", 'Unknown target source "' + target + '".');
  }
  const path = route(graph, span.sourceId, target);
  const limit = options.limit ?? DEFAULT_MATCH_LIMIT;
  const matches: WikitextMappingMatch[] = [];
  let truncated = false;
  if (path) {
    for (const match of mappings(path, span, options.includeCoarse ?? true)) {
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
      matches.push(match);
    }
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- 本地数组，产物 target 为 ES2022。
  matches.sort((left, right) => left.to.start - right.to.start);
  const unmapped = subtract(span, matches);
  const coverage = !matches.length ? "none" : !unmapped.length ? "complete" : "partial";
  return { matches, unmapped, coverage, truncated };
}

/** 用已知目标范围从原范围中减去，得到未映射部分。 */
function subtract(
  span: WikitextSourceSpan,
  matches: readonly WikitextMappingMatch[],
): WikitextSourceSpan[] {
  if (span.start === span.end) return [];
  const ranges = matches
    .map(({ from }) => from)
    // oxlint-disable-next-line unicorn/no-array-sort -- 产物 target 为 ES2022。
    .sort((left, right) => left.start - right.start);
  const result: WikitextSourceSpan[] = [];
  let cursor = span.start;
  for (const { start, end } of ranges) {
    if (start > cursor) {
      result.push({ sourceId: span.sourceId, start: cursor, end: start });
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < span.end) {
    result.push({ sourceId: span.sourceId, start: cursor, end: span.end });
  }
  return result;
}
