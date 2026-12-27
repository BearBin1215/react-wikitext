import { WikitextError } from "../errors";
import { createLineIndex, type LineIndex } from "../position";
import { isSpanWithin } from "./span";
import { findNodeById, flattenNodes } from "../nodeIndex";
import { projectRange, route, type SegmentIndex, type Overlap } from "./relations";
import { type WikitextParsedSnapshot, type WikitextRenderSnapshot } from "../model";
import type {
  WikitextMapOptions,
  WikitextMappingMatch,
  WikitextMappingPrecision,
  WikitextMappingResult,
  WikitextSourceGraph,
  WikitextSourceId,
  WikitextSourcePosition,
  WikitextSourceSpan,
  WikitextTextSource,
} from "./types";

const DEFAULT_MATCH_LIMIT = 64;
const DEFAULT_NODE_LIMIT = 128;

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

/** 渲染节点的定位结果。 */
export interface WikitextNodeLocation {
  readonly nodeId: string;
  readonly span: WikitextSourceSpan;
  readonly precision: WikitextMappingPrecision;
}

/**
 * 把渲染节点定位到目标文本源。
 *
 * 语义节点没有来源时返回空结果；生成节点不伪造精确范围。
 * @param snapshot 解析或渲染快照。
 * @param nodeId 快照内的语义节点 id。
 * @param options 目标源与结果上限。
 */
export function locateRenderedNode(
  snapshot: WikitextParsedSnapshot | WikitextRenderSnapshot,
  nodeId: string,
  options: WikitextMapOptions = {},
): WikitextMappingResult {
  const node = findNodeById(snapshot.ast, nodeId);
  const origin = node?.origin;
  if (!origin) {
    return { matches: [], unmapped: [], coverage: "none", truncated: false };
  }
  return mapSourceSpan(
    snapshot.graph,
    { sourceId: origin.sourceId, start: origin.start, end: origin.end },
    options,
  );
}

/**
 * 查找渲染结果中与目标源码范围相交的语义节点。
 *
 * 结果按源码顺序排列；达到上限时返回 `truncated`，不把未返回的节点当作不存在。
 * @param snapshot 解析或渲染快照。
 * @param span 目标源码范围。
 * @param options 结果上限与是否允许粗粒度匹配。
 */
export function findRenderedNodes(
  snapshot: WikitextParsedSnapshot | WikitextRenderSnapshot,
  span: WikitextSourceSpan,
  options: { readonly limit?: number; readonly includeCoarse?: boolean } = {},
): { readonly nodes: readonly WikitextNodeLocation[]; readonly truncated: boolean } {
  const limit = options.limit ?? DEFAULT_NODE_LIMIT;
  const includeCoarse = options.includeCoarse ?? true;
  const nodes: WikitextNodeLocation[] = [];
  let truncated = false;
  assertSpan(indexOf(snapshot.graph), span);
  const paths = new Map<string, readonly SegmentIndex[] | undefined>();
  for (const node of flattenNodes(snapshot.ast)) {
    const origin = node.origin;
    if (!origin) continue;
    if (!paths.has(origin.sourceId))
      paths.set(origin.sourceId, route(snapshot.graph, origin.sourceId, span.sourceId));
    const path = paths.get(origin.sourceId);
    if (!path) continue;
    let seen: Set<string> | undefined;
    const { sourceId, start, end } = origin;
    for (const match of mappings(path, { sourceId, start, end }, includeCoarse)) {
      // 空范围按插入点处理。同一起点相交，非空范围的终点仍不包含在内。
      if (
        match.to.start !== span.start &&
        (match.to.end <= span.start || match.to.start >= span.end)
      ) {
        continue;
      }
      seen ??= new Set();
      const key = match.to.start + ":" + match.to.end + ":" + match.precision;
      if (seen.has(key)) continue;
      seen.add(key);
      if (nodes.length >= limit) {
        truncated = true;
        break;
      }
      nodes.push({ nodeId: node.id, span: match.to, precision: match.precision });
    }
    if (truncated) {
      break;
    }
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- 产物 target 为 ES2022。
  const ordered = nodes.sort((left, right) => left.span.start - right.span.start);
  return { nodes: ordered, truncated };
}
