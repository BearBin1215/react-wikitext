import type { WikitextSyntaxNode } from "../ast/model";

/**
 * 分类链接的剥离区间：包含分类链接自身，以及它左侧的 `\n\s*`。
 *
 * MediaWiki 在处理内部链接时对分类链接执行
 * `preg_replace( '/\n\s*$/', '', $s . $prefix )`（Parser::handleInternalLinks2），
 * 也就是把分类链接左侧的换行与空白一并删掉，分类链接本身不产生输出。
 * 这些字符不参与行级分段，因此既不计入空行，也不会触发缩进预格式化或打断列表。
 */
export interface RemovedRange {
  readonly start: number;
  readonly end: number;
}

/** 在处理内部链接前就已经不产生输出的节点；它们对左侧上下文是透明的。 */
const TRANSPARENT_TYPES = new Set(["category", "comment", "include", "noinclude"]);

/**
 * 向左寻找分类链接之前的 `\n\s*` 起点。
 *
 * MediaWiki 的正则取最左侧的匹配，因此要一直回退到这段尾部空白里最靠左的换行；
 * 遇到会产生输出的节点或非空白字符时停止，已找到的换行仍然有效。
 */
function stripStart(
  source: string,
  nodes: readonly WikitextSyntaxNode[],
  index: number,
): number | undefined {
  let cursor = nodes[index]!.range[0];
  let newline: number | undefined;
  for (let position = index - 1; position >= 0; position--) {
    const node = nodes[position]!;
    if (node.range[1] > cursor) {
      return newline;
    }
    if (node.type !== "text") {
      if (!TRANSPARENT_TYPES.has(node.type)) {
        return newline;
      }
      cursor = node.range[0];
      continue;
    }
    let offset = Math.min(cursor, node.range[1]);
    while (offset > node.range[0]) {
      const character = source[offset - 1]!;
      if (character === "\n") {
        newline = offset - 1;
      } else if (!/\s/u.test(character)) {
        return newline;
      }
      offset--;
    }
    cursor = node.range[0];
  }
  return newline;
}

/** 收集当前容器内所有分类链接的剥离区间，按起点排序并合并重叠。 */
export function categoryRemovedRanges(
  source: string,
  nodes: readonly WikitextSyntaxNode[],
): RemovedRange[] {
  const ranges: RemovedRange[] = [];
  for (const [index, node] of nodes.entries()) {
    if (node.type !== "category") {
      continue;
    }
    ranges.push({ start: stripStart(source, nodes, index) ?? node.range[0], end: node.range[1] });
  }
  ranges.sort((left, right) => left.start - right.start);
  const merged: RemovedRange[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      if (range.end > last.end) {
        merged[merged.length - 1] = { start: last.start, end: range.end };
      }
      continue;
    }
    merged.push(range);
  }
  return merged;
}

/**
 * 按终点二分查找区间：返回第一个 `end` 超过 `offset` 的下标。
 * 区间按起点升序时它之后的区间都可能覆盖 `offset`，调用方仍需逐个判断起点。
 * 不可见区间的行内裁剪共用这套查找。
 */
export function firstRangeEndingAfter(
  ranges: readonly { readonly end: number }[],
  offset: number,
): number {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle]!.end <= offset) {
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
  for (const range of removed) {
    if (range.end <= cursor) {
      continue;
    }
    if (range.start >= end) {
      break;
    }
    if (range.start > cursor) {
      spans.push([cursor, Math.min(range.start, end)]);
    }
    cursor = Math.max(cursor, Math.min(range.end, end));
  }
  if (cursor < end) {
    spans.push([cursor, end]);
  }
  return spans;
}

/** 该偏移是否落在剥离区间内；用于判断某个换行是否已被剥离。 */
export function isRemovedOffset(removed: readonly RemovedRange[], offset: number): boolean {
  const range = removed[firstRangeEndingAfter(removed, offset)];
  return range !== undefined && range.start <= offset && offset < range.end;
}
