import type { SyntaxRecord } from "../../syntax/model";

export interface RemovedRange {
  readonly start: number;
  readonly end: number;
}

/**
 * 只在遇到分类时检查其左侧的空白和透明节点。到达上一个分类时复用它的
 * 最左换行位置，使每个节点最多参与一次回溯。可见字符和交叠边界结束匹配。
 */
function precedingNewline(
  source: string,
  nodes: readonly SyntaxRecord[],
  index: number,
  previous: number | undefined,
): number | undefined {
  let cursor = nodes[index]!.range[0];
  let newline: number | undefined;
  for (let i = index - 1; i >= 0; i--) {
    const {
      type,
      range: [start, end],
    } = nodes[i]!;
    if (end > cursor) break;
    if (type === "category") return previous ?? newline;
    if (type === "text") {
      for (let offset = end - 1; offset >= start; offset--) {
        const char = source[offset]!;
        if (char === "\n") newline = offset;
        else if (!/\s/u.test(char)) return newline;
      }
    } else if (type !== "comment" && type !== "include" && type !== "noinclude") break;
    cursor = start;
  }
  return newline;
}

/** 输入按起点有序。合并行组时保留相邻区间之间的外层换行。 */
function appendRange(ranges: RemovedRange[], range: RemovedRange, adjacent: boolean): void {
  const last = ranges.at(-1);
  if (last && (range.start < last.end || (adjacent && range.start === last.end))) {
    if (range.end > last.end) ranges[ranges.length - 1] = { start: last.start, end: range.end };
  } else {
    ranges.push(range);
  }
}

/** 按 Parser::handleInternalLinks2 剥离分类及其左侧的 `\n\s*`，避免影响分段、缩进和列表。 */
export function categoryRemovedRanges(
  source: string,
  nodes: readonly SyntaxRecord[],
): RemovedRange[] {
  const ranges: RemovedRange[] = [];
  let newline: number | undefined;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.type !== "category") continue;
    newline = precedingNewline(source, nodes, index, newline);
    appendRange(ranges, { start: newline ?? node.range[0], end: node.range[1] }, true);
  }
  return ranges;
}

export function mergeRanges(ranges: RemovedRange[], adjacent = true): RemovedRange[] {
  ranges.sort((left, right) => left.start - right.start);
  const merged: RemovedRange[] = [];
  for (const range of ranges) appendRange(merged, range, adjacent);
  return merged;
}

/** 语法节点和合并后的区间均按终点有序。返回第一个终点超过 offset 的下标。 */
export function firstRangeEndingAfter(
  ranges: readonly RemovedRange[] | readonly SyntaxRecord[],
  offset: number,
): number {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const range = ranges[middle]!;
    if (("range" in range ? range.range[1] : range.end) <= offset) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/** `[start, end)` 去掉剥离区间后剩余的可见子区间。 */
export function visibleSpans(
  start: number,
  end: number,
  removed: readonly RemovedRange[],
): Array<[number, number]> {
  if (removed.length === 0) {
    return start < end ? [[start, end]] : [];
  }
  const spans: Array<[number, number]> = [];
  let cursor = start;
  for (let index = firstRangeEndingAfter(removed, start); index < removed.length; index++) {
    const range = removed[index]!;
    if (range.start >= end) {
      break;
    }
    if (range.start > cursor) {
      spans.push([cursor, range.start]);
    }
    cursor = range.end;
  }
  if (cursor < end) {
    spans.push([cursor, end]);
  }
  return spans;
}
