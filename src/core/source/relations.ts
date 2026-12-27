import type { WikitextSourceGraph, WikitextSourceSegment, WikitextSourceSpan } from "./types";

export interface Overlap {
  segment: WikitextSourceSegment;
  from: WikitextSourceSpan;
  to: WikitextSourceSpan;
  start: number;
  end: number;
}

/** 等长复制可以投影内部插入点。CRLF 只能投影两端。 */
function projectBoundary(
  offset: number,
  from: WikitextSourceSpan,
  to: WikitextSourceSpan,
): number | undefined {
  if (offset === from.end) return to.end;
  if (offset === from.start || from.end - from.start === to.end - to.start)
    return to.start + offset - from.start;
  return undefined;
}

/** 两端都有精确对应位置时，区间和插入点共用同一投影规则。 */
export function projectRange(
  start: number,
  end: number,
  from: WikitextSourceSpan,
  to: WikitextSourceSpan,
): WikitextSourceSpan | undefined {
  const left = projectBoundary(start, from, to);
  const right = start === end ? left : projectBoundary(end, from, to);
  if (left === undefined || right === undefined) return undefined;
  return { sourceId: to.sourceId, start: left, end: right };
}

/** 同一对文本源之间的单向查询。保留原片段引用，只按需要查询的方向建立区间索引。 */
export class SegmentIndex {
  private readonly segments: WikitextSourceSegment[] = [];
  private ends?: number[];
  private continuous = true;

  constructor(
    private readonly sourceId: string,
    private readonly targetId: string,
  ) {}

  add(segment: WikitextSourceSegment): void {
    // 换行归一化通常有大量连续片段。只有两侧都无缺口且没有独立调用身份时，才能合并投影边界。
    const previous = this.segments.at(-1);
    if (
      segment.precision !== "exact" ||
      segment.invocationId !== undefined ||
      segment.occurrenceId !== undefined ||
      (previous &&
        (previous.from!.end !== segment.from!.start ||
          previous.to!.end !== segment.to!.start ||
          previous.from!.sourceId !== segment.from!.sourceId))
    ) {
      this.continuous = false;
    }
    this.segments.push(segment);
  }

  private input(segment: WikitextSourceSegment): WikitextSourceSpan {
    return segment.from!.sourceId === this.sourceId ? segment.from! : segment.to!;
  }

  private output(segment: WikitextSourceSegment): WikitextSourceSpan {
    return segment.from!.sourceId === this.sourceId ? segment.to! : segment.from!;
  }

  private boundary(offset: number): number | undefined {
    let low = 0;
    let high = this.segments.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const segment = this.segments[mid]!;
      const from = this.input(segment);
      if (offset < from.start) high = mid;
      else if (offset > from.end) low = mid + 1;
      else return projectBoundary(offset, from, this.output(segment));
    }
    return undefined;
  }

  /** 连续变换中的公共边界只投影一次，整个调用也无需按换行拆成多个匹配。 */
  continuousSpan(span: WikitextSourceSpan): WikitextSourceSpan | undefined {
    if (!this.continuous) return undefined;
    const start = this.boundary(span.start);
    const end = span.start === span.end ? start : this.boundary(span.end);
    if (start === undefined || end === undefined) return undefined;
    return { sourceId: this.targetId, start, end };
  }

  /** 隐式平衡区间树。每个中点记录整棵子树的最大终点，外层调用不会阻挡跳过已结束的兄弟区间。 */
  private index(low: number, high: number, ends: number[]): number {
    if (low >= high) return 0;
    const mid = (low + high) >>> 1;
    const end = Math.max(
      this.input(this.segments[mid]!).end,
      this.index(low, mid, ends),
      this.index(mid + 1, high, ends),
    );
    ends[mid] = end;
    return end;
  }

  *overlaps(span: WikitextSourceSpan, low = 0, high = this.segments.length): Generator<Overlap> {
    if (low >= high) return;
    if (!this.ends) {
      // oxlint-disable-next-line unicorn/no-array-sort -- 内部索引独占此数组，不改写来源图。
      this.segments.sort((a, b) => this.input(a).start - this.input(b).start);
      this.ends = [];
      this.index(0, this.segments.length, this.ends);
    }
    const mid = (low + high) >>> 1;
    if (this.ends[mid]! < span.start) return;
    if (low < mid) yield* this.overlaps(span, low, mid);
    const segment = this.segments[mid]!;
    const from = this.input(segment);
    if (from.start > span.end) return;
    const start = Math.max(span.start, from.start);
    const end = Math.min(span.end, from.end);
    const exact = segment.precision === "exact";
    // 精确片段保留两端的插入点。调用只覆盖半开区间，空调用单独锚定在输出位置。
    const point =
      span.start === span.end &&
      start === end &&
      (exact || start < from.end || from.start === from.end);
    if (end > start || point) {
      const target = this.output(segment);
      const to = exact ? projectRange(start, end, from, target) : target;
      if (to) yield { segment, from, to, start, end };
    }
    if (mid + 1 < high) yield* this.overlaps(span, mid + 1, high);
  }
}

type Neighbors = Map<string, Map<string, SegmentIndex>>;
const cache = new WeakMap<WikitextSourceGraph, Neighbors>();

function neighbors(graph: WikitextSourceGraph): Neighbors {
  const cached = cache.get(graph);
  if (cached) return cached;
  const index: Neighbors = new Map();
  function add(source: string, target: string, segment: WikitextSourceSegment) {
    let adjacent = index.get(source);
    if (!adjacent) index.set(source, (adjacent = new Map()));
    let relations = adjacent.get(target);
    if (!relations) adjacent.set(target, (relations = new SegmentIndex(source, target)));
    relations.add(segment);
  }
  for (const segment of graph.segments) {
    if (!segment.from || !segment.to) continue;
    add(segment.from.sourceId, segment.to.sourceId, segment);
    add(segment.to.sourceId, segment.from.sourceId, segment);
  }
  cache.set(graph, index);
  return index;
}

/** 页面与各模板的变换链在展开文本处相接。先在源目录寻路，避免沿反向片段绕回同一份源码。 */
export function route(
  graph: WikitextSourceGraph,
  source: string,
  target: string,
): readonly SegmentIndex[] | undefined {
  if (source === target) return [];
  const index = neighbors(graph);
  if (!index.has(target)) return undefined;
  const previous = new Map<string, string>([[source, source]]);
  for (const id of previous.keys()) {
    const adjacent = index.get(id);
    if (!adjacent) continue;
    if (adjacent.has(target)) {
      const path = [adjacent.get(target)!];
      let cursor = id;
      while (cursor !== source) {
        const parent = previous.get(cursor)!;
        path.push(index.get(parent)!.get(cursor)!);
        cursor = parent;
      }
      // oxlint-disable-next-line unicorn/no-array-reverse -- 仅反转本次查询的局部路径。
      return path.reverse();
    }
    for (const next of adjacent.keys()) {
      if (!previous.has(next)) previous.set(next, id);
    }
  }
  return undefined;
}
