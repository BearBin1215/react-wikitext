import type { Element, ElementContent } from "hast";
import { element } from "./primitives";

export const FILLER_CLASS = "wikitext-table__cell--filler";

/** 超过该逻辑列数的表格不补空单元格，避免异常 colspan 放大 DOM。 */
const MAX_FILLER_COLUMNS = 100;
/** 单张表最多补充的空单元格数量；超过时只收敛 span、不补格。 */
const MAX_FILLER_CELLS = 1_000;

interface ActiveSpan {
  readonly start: number;
  /** 半开区间结束列。 */
  readonly end: number;
  readonly endRow: number;
}

function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function spanValue(value: number): number {
  return Math.min(Math.max(Math.floor(value), 1), 1_000);
}

function nextFree(
  column: number,
  spans: readonly ActiveSpan[],
): { readonly column: number; readonly available: number } {
  let current = column;
  for (const span of spans) {
    if (span.end <= current) {
      continue;
    }
    if (span.start > current) {
      return { column: current, available: span.start - current };
    }
    current = span.end;
  }
  return { column: current, available: Number.POSITIVE_INFINITY };
}

function isCell(node: ElementContent): node is Element {
  return node.type === "element" && (node.tagName === "td" || node.tagName === "th");
}

/** 每个行组单独计算跨行占位，所有行组共用列宽和补位预算。 */
export function applyTableLayout(rowGroups: readonly (readonly Element[])[]): void {
  const coverage: { row: Element; occupied: number }[] = [];
  let width = 0;
  let totalOccupied = 0;

  for (const rows of rowGroups) {
    const rowCount = rows.length;
    let active: ActiveSpan[] = [];
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
      const live = active.filter((span) => span.endRow > rowIndex);
      // oxlint-disable-next-line unicorn/no-array-sort -- ES2022 target has no toSorted
      live.sort((a, b) => a.start - b.start);
      const added: ActiveSpan[] = [];
      let cursor = 0;
      let occupied = 0;
      const row = rows[rowIndex]!;
      for (const cell of row.children) {
        if (!isCell(cell)) continue;
        const { properties } = cell;
        const columns = numeric(properties.colSpan);
        const lines = numeric(properties.rowSpan);
        const slot = nextFree(cursor, live);
        const colSpan = Math.min(spanValue(columns ?? 1), slot.available);
        const rowSpan = Math.min(spanValue(lines ?? 1), rowCount - rowIndex);
        if (columns !== undefined) properties.colSpan = colSpan;
        if (lines !== undefined) properties.rowSpan = rowSpan;
        occupied += colSpan;
        if (rowSpan > 1) {
          added.push({
            start: slot.column,
            end: slot.column + colSpan,
            endRow: rowIndex + rowSpan,
          });
        }
        cursor = slot.column + colSpan;
      }
      let end = cursor;
      for (const span of live) {
        end = Math.max(end, span.end);
        occupied += span.end - span.start;
      }
      coverage.push({ row, occupied });
      totalOccupied += occupied;
      width = Math.max(width, end);
      active = [...live, ...added];
    }
  }

  // 同一行的占位互不重叠，空位总数等于网格面积减去已有占位。
  if (width > MAX_FILLER_COLUMNS || width * coverage.length - totalOccupied > MAX_FILLER_CELLS)
    return;
  for (const { row, occupied } of coverage) {
    for (let column = occupied; column < width; column++) {
      row.children.push(element("td", { className: [FILLER_CLASS] }, []));
    }
  }
}
