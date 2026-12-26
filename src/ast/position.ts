import type { WikitextPoint, WikitextPosition, WikitextRange } from "./model";

/**
 * 源码行索引：把 offset 换算成行列坐标，并提供各阶段共用的行查询。
 * `lineAt` 与 `lineRange` 都以 0 基行号工作，避免各处重复构建行表。
 */
export interface LineIndex {
  point(offset: number): WikitextPoint;
  /** 包含该 offset 的 0 基行号；offset 超出源码时回退到末行。 */
  lineAt(offset: number): number;
  /** 该行的源码区间，不含换行符。 */
  lineRange(line: number): WikitextRange;
  /** 行数；末尾换行会产生一行空行。 */
  readonly lineCount: number;
}

/** 在行索引之上补充范围换算；供归一化阶段使用。 */
export interface PositionIndex extends LineIndex {
  position(range: WikitextRange): WikitextPosition;
}

/** 建立源码的行起点表，按 UTF-16 offset 计算 unist 的 1 基行列。 */
export function createLineIndex(source: string): LineIndex {
  const lineStarts: number[] = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\n" || (source[index] === "\r" && source[index + 1] !== "\n")) {
      lineStarts.push(index + 1);
    }
  }

  // 多数查询停留在当前行或按源码顺序前进一行。跨行跳转仍用二分查找。
  const max = lineStarts.length - 1;
  let last = 0;
  const lineAt = (offset: number): number => {
    if (max === 0) return 0;
    if (offset >= lineStarts[last]!) {
      if (last === max || offset < lineStarts[last + 1]!) return last;
      if (last + 1 === max || offset < lineStarts[last + 2]!) return ++last;
    }
    let low = 0;
    let high = max;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle]! <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    last = low;
    return low;
  };

  return {
    lineCount: lineStarts.length,
    lineAt,
    lineRange(line) {
      const start = lineStarts[line];
      if (start === undefined) return [source.length, source.length];
      const next = lineStarts[line + 1];
      if (next === undefined) return [start, source.length];
      const end = source[next - 1] === "\n" && source[next - 2] === "\r" ? next - 2 : next - 1;
      return [start, end];
    },
    point(offset) {
      const line = lineAt(offset);
      return { line: line + 1, column: offset - lineStarts[line]! + 1, offset };
    },
  };
}

/** 在行索引之上补充范围换算。 */
export function createPositionIndex(source: string): PositionIndex {
  const index = createLineIndex(source);
  return {
    ...index,
    position(range) {
      return { start: index.point(range[0]), end: index.point(range[1]) };
    },
  };
}
