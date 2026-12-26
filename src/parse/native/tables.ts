import { hiddenTagEnd } from "./blocks";
import { content, node, text, type ScanContext, type Token } from "./context";
import { behaviorSwitch } from "./inline";
import { MIN_ATTRIBUTE_NODES, scanAttributes } from "./tagAttributes";

type CellKind = "td" | "th" | "caption";

interface Cell {
  readonly start: number;
  readonly markerEnd: number;
  readonly kind: CellKind;
  separator?: number;
}

function syntax(ctx: ScanContext, start: number, end: number): Token {
  const children = ctx.source.slice(start, end).includes("<")
    ? content(start, end)
    : [text(ctx.source, start, end)];
  return node("table-syntax", start, end, children);
}

/** 遇到换行或顶层单元格分隔符即返回。续行中的双竖线仍是单元格正文。 */
function scanLine(ctx: ScanContext, start: number, end: number, cell?: Cell): number {
  const { source } = ctx;
  let cursor = start;
  while (cursor < end && source[cursor] !== "\n") {
    const char = source[cursor];
    if (
      char === "<" ||
      char === "[" ||
      char === "{" ||
      (char === "-" && source[cursor + 1] === "{")
    ) {
      const close = ctx.close(cursor);
      if (close !== undefined && close <= end) {
        cursor = close;
        continue;
      }
    }
    if (cell) {
      if (
        (char === "|" || (char === "!" && cell.kind === "th")) &&
        cursor + 1 < end &&
        source[cursor + 1] === char
      ) {
        return cursor;
      }
      if (char === "|") cell.separator ??= cursor;
    }
    cursor++;
  }
  return cursor;
}

function buildCell(ctx: ScanContext, cell: Cell, end: number): Token {
  const { start, markerEnd, kind, separator } = cell;
  const { token, attributes } = scanAttributes(
    ctx,
    markerEnd,
    separator ?? markerEnd,
    "table",
    kind,
  );
  const inner = separator === undefined ? markerEnd : separator + 1;
  return node(
    "td",
    start,
    end,
    [
      syntax(ctx, start, markerEnd),
      token,
      node(
        "td-inner",
        inner,
        end,
        inner === end ? [text(ctx.source, end, end)] : content(inner, end, "cell"),
      ),
    ],
    { subtype: kind },
    attributes,
  );
}

/** 行首空白限空格和制表符。全角空格保留为正文。 */
function skipIndent(ctx: ScanContext, start: number, end: number, lineStart = false): number {
  const { source } = ctx;
  let cursor = start;
  while (cursor < end) {
    if (source[cursor] === " " || source[cursor] === "\t") {
      lineStart = false;
      cursor++;
    } else if (lineStart && source.startsWith("__", cursor)) {
      const control = behaviorSwitch(ctx, cursor, end);
      if (!control) break;
      cursor = control.end;
    } else if (source[cursor] === "<") {
      const close = hiddenTagEnd(ctx, cursor, end);
      if (close === undefined) break;
      cursor = close;
    } else {
      break;
    }
  }
  return cursor;
}

export interface TableOpening {
  readonly marker: number;
  readonly indentStart: number;
  readonly indentEnd: number;
}

/**
 * 在有效行首向前确认表格。冒号之间允许透明标记，空白只能在整组冒号两侧。
 * 连续冒号合为一个 dd，若被注释隔开则分别按普通行首标记与正文扫描。
 */
export function tableOpening(
  ctx: ScanContext,
  start: number,
  end: number,
): TableOpening | undefined {
  const { source } = ctx;
  if (ctx.config.excludes?.includes("table")) return undefined;
  const indentStart = skipIndent(ctx, start, end, true);
  let cursor = indentStart;
  let count = 0;
  let after = indentStart;
  while (cursor < end && source[cursor] === ":") {
    count++;
    after = ++cursor;
    while (cursor < end && source[cursor] === "<") {
      const close = hiddenTagEnd(ctx, cursor, end);
      if (close === undefined) break;
      cursor = close;
    }
  }
  const marker = skipIndent(ctx, cursor, end);
  if (marker + 2 > end || !source.startsWith("{|", marker)) return undefined;
  const indentEnd = after === indentStart + count ? after : indentStart;
  return { marker, indentStart, indentEnd };
}

/**
 * 标记拥有其前一个换行及缩进。新标记才结束上一格，保留续行及行间正文。
 * 首次定位时记录各层内表的结束位置。实际构造单元格时只需扫描直属行，并跳过整张内表。
 */
export function scanTable(ctx: ScanContext, start: number, end: number): Token {
  const { source } = ctx;
  let cursor = scanLine(ctx, start + 2, end);
  const table = scanAttributes(ctx, start + 2, cursor, "table", "table");
  const children = [syntax(ctx, start, start + 2), table.token];
  let row: { start: number; children: Token[]; attributes: Token["attributes"] } | undefined;
  let cell: Cell | undefined;
  let bodyStart = cursor;
  const nested: number[] = [];
  // 表格和行各有自身、语法标记、标记文本及属性容器。每格还包含正文容器和内容。
  let minimum = 4 + MIN_ATTRIBUTE_NODES * table.attributes.length;

  const closeBody = (stop: number): void => {
    const target = row?.children ?? children;
    if (cell) {
      const token = buildCell(ctx, cell, stop);
      minimum += 6 + MIN_ATTRIBUTE_NODES * token.attributes.length;
      ctx.requireNodes(minimum);
      target.push(token);
      cell = undefined;
    } else if (bodyStart < stop) {
      minimum += 2;
      ctx.requireNodes(minimum);
      target.push(node("table-inter", bodyStart, stop, content(bodyStart, stop, "cell")));
    }
  };
  const closeRow = (stop: number): void => {
    if (row) {
      children.push(node("tr", row.start, stop, row.children, {}, row.attributes));
      row = undefined;
    }
  };
  while (cursor < end) {
    const marker = skipIndent(ctx, cursor + 1, end);
    if (marker === end) break;
    const char = source[marker];
    const next = marker + 1 < end ? source[marker + 1] : undefined;
    if (char === "{" || char === ":" || char === "_") {
      const opening = tableOpening(ctx, cursor + 1, end);
      if (opening) {
        const known = ctx.tableEnds?.get(opening.marker);
        if (known !== undefined && known <= end) {
          // 闭合标记后可能还有跨行标签，仍按普通续行扫描行尾。
          cursor = scanLine(ctx, known, end);
          continue;
        }
        nested.push(opening.marker);
      }
    } else if (nested.length && char === "|" && next === "}") {
      (ctx.tableEnds ??= new Map()).set(nested.pop()!, marker + 2);
    } else if (!nested.length && (char === "|" || char === "!")) {
      closeBody(cursor);
      if (char === "|" && next === "}") {
        closeRow(cursor);
        children.push(syntax(ctx, cursor, marker + 2));
        return node("table", start, marker + 2, children, {}, table.attributes);
      }
      if (char === "|" && next === "-") {
        closeRow(cursor);
        let after = marker + 2;
        while (after < end && source[after] === "-") after++;
        bodyStart = scanLine(ctx, after, end);
        const attrs = scanAttributes(ctx, after, bodyStart, "table", "tr");
        minimum += 4 + MIN_ATTRIBUTE_NODES * attrs.attributes.length;
        ctx.requireNodes(minimum);
        row = {
          start: cursor,
          children: [syntax(ctx, cursor, after), attrs.token],
          attributes: attrs.attributes,
        };
        cursor = bodyStart;
        continue;
      }
      const kind = char === "!" ? "th" : next === "+" ? "caption" : "td";
      let markerEnd = marker + (kind === "caption" ? 2 : 1);
      // 同行分隔符确定前一格的终点。最后一格可有续行，延迟到下一行标记处关闭。
      for (;;) {
        cell = { start: cursor, markerEnd, kind };
        cursor = scanLine(ctx, markerEnd, end, cell);
        if (cursor === end || source[cursor] === "\n") break;
        closeBody(cursor);
        markerEnd = cursor + 2;
      }
      continue;
    }
    cursor = scanLine(ctx, marker, end);
  }
  // 所有未闭合的内表都延伸至当前容器末尾。
  for (const marker of nested) (ctx.tableEnds ??= new Map()).set(marker, end);
  closeBody(end);
  closeRow(end);
  return node("table", start, end, children, {}, table.attributes);
}
