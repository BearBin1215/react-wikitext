import { hiddenTagEnd } from "./blocks";
import { content, node, text, type ScanContext, type Token } from "./context";
import { readBehaviorSwitch } from "./inline";
import { isEmbeddedLink, splitLink } from "./links";
import { asciiTrimStartIndex, asciiTrimEndIndex } from "../../core/whitespace";
import { MIN_ATTRIBUTE_NODES, scanAttributes } from "./tagAttributes";

type CellKind = "td" | "th" | "caption";

interface Cell {
  readonly start: number;
  readonly markerEnd: number;
  readonly kind: CellKind;
  separator?: number;
  link?: number;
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
  const firstLine = cell && cell.markerEnd === start;
  let attributes = firstLine;
  let cursor = start;
  while (cursor < end && source[cursor] !== "\n") {
    const char = source[cursor];
    if (cell) {
      const next = cursor + 1 < end ? source[cursor + 1] : undefined;
      if (firstLine && char === next && (char === "|" || (char === "!" && cell.kind === "th")))
        return cursor;
      if (char === "[" && next === "[") {
        attributes = false;
        const close = ctx.close(cursor);
        if (close !== undefined && close <= end) {
          // 文件选项和分类排序键中的换行和分隔符都不切格。定位边界时只读目标。
          if (isEmbeddedLink(ctx, cursor, close)) {
            cursor = close;
            continue;
          }
          cell.link = cursor;
        }
      }
      if (attributes && char === "|") cell.separator ??= cursor;
    }
    if (
      char === "<" ||
      (!cell && char === "[") ||
      char === "{" ||
      (char === "-" && source[cursor + 1] === "{")
    ) {
      const close = ctx.close(cursor);
      if (close !== undefined && close <= end) {
        cursor = ctx.lineBreak(cursor) ?? close;
        continue;
      }
    }
    cursor++;
  }
  return cursor;
}

function cellStart({ markerEnd, separator }: Cell) {
  return separator === undefined ? markerEnd : separator + 1;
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
  const inner = cellStart(cell);
  return node(
    "td",
    start,
    end,
    [
      syntax(ctx, start, markerEnd),
      token,
      node("td-inner", inner, end, content(inner, end, "cell")),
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
    } else if (lineStart && source[cursor] === "_") {
      const control = readBehaviorSwitch(ctx, cursor, end);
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
 * 首次定位时记录各层内表的结束位置。除需确认跨格链接闭括号的归属外，后续扫描可跳过整张内表。
 */
export function scanTable(ctx: ScanContext, start: number, end: number): Token {
  const { source } = ctx;
  let cursor = scanLine(ctx, start + 2, end);
  const table = scanAttributes(ctx, start + 2, cursor, "table", "table");
  const children = [syntax(ctx, start, start + 2), table.token];
  let row: { start: number; children: Token[]; attributes: Token["attributes"] } | undefined;
  let cell: Cell | undefined;
  const inherited = ctx.tableLabelEnds?.get(start);
  let continuation: { starts: number[]; afterTable: number; labelEnd: number } | undefined =
    inherited === undefined ? undefined : { starts: [], afterTable: 0, labelEnd: inherited };
  let bodyStart = cursor;
  const nested: number[] = [];
  // 表格和行各有自身、语法标记、标记文本及属性容器。每格还包含正文容器和内容。
  let minimum = 4 + MIN_ATTRIBUTE_NODES * table.attributes.length;

  // 跨格后只有标签格式仍生效。属性覆盖闭括号时，各格均回退到原文。
  function discardLabel(starts: number[]) {
    for (const offset of starts) {
      ctx.linkParts?.delete(offset);
      ctx.tableLabelEnds?.delete(offset);
    }
    continuation = undefined;
  }

  function continueLabel(body: number, stop: number) {
    if (!continuation) return;
    const { starts, afterTable, labelEnd } = continuation;
    const from = Math.max(body, afterTable);
    if (from > labelEnd) return discardLabel(starts);
    if (from < stop) {
      const raw = source.slice(from, Math.min(stop, labelEnd));
      const left = from + asciiTrimStartIndex(raw);
      const right = stop < labelEnd ? Math.max(left, from + asciiTrimEndIndex(raw)) : labelEnd;
      starts.push(from);
      const parts = (ctx.linkParts ??= new Map());
      parts.set(
        from,
        node("link-label", from, Math.min(stop, labelEnd + 2), content(left, right, "link")),
      );
    }
    if (stop >= labelEnd) continuation = undefined;
  }

  function afterNestedTable(offset: number) {
    if (!continuation) return;
    if (continuation.labelEnd < offset) continuation = undefined;
    else continuation.afterTable = offset;
  }

  const closeBody = (stop: number): void => {
    const target = row?.children ?? children;
    continueLabel(cell ? cellStart(cell) : bodyStart, stop);
    if (cell) {
      if (cell.link !== undefined && ctx.close(cell.link)! > stop) {
        const labelEnd = splitLink(ctx, cell.link, end, stop);
        if (labelEnd !== undefined) continuation = { starts: [cell.link], afterTable: 0, labelEnd };
      }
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
  // 只在首行分格。内表只检查属性是否覆盖闭括号，留待进入相应容器时再构造节点。
  function scanCells(marker: number, check?: typeof continuation) {
    const kind =
      source[marker] === "!"
        ? "th"
        : marker + 1 < end && source[marker + 1] === "+"
          ? "caption"
          : "td";
    let markerEnd = marker + (kind === "caption" ? 2 : 1);
    for (;;) {
      const part: Cell = { start: cursor, markerEnd, kind };
      cursor = scanLine(ctx, markerEnd, end, part);
      if (check) {
        if (part.start < check.labelEnd && cellStart(part) > check.labelEnd)
          discardLabel(check.starts);
      } else cell = part;
      if (cursor === end || source[cursor] === "\n") return;
      if (!check) closeBody(cursor);
      markerEnd = cursor + 2;
    }
  }
  while (cursor < end) {
    const marker = skipIndent(ctx, cursor + 1, end);
    if (marker === end) break;
    const char = source[marker];
    const next = marker + 1 < end ? source[marker + 1] : undefined;
    // 跨格链接只由起始表检查一次闭括号的归属，内表收到的终点已通过检查。
    const check =
      continuation && continuation.labelEnd !== inherited && marker <= continuation.labelEnd
        ? continuation
        : undefined;
    let attributes = false;
    if (char === "{" || char === ":" || char === "_") {
      const opening = tableOpening(ctx, cursor + 1, end);
      if (opening) {
        if (!nested.length && continuation) {
          continueLabel(cell ? cellStart(cell) : bodyStart, cursor);
          if (continuation) {
            continuation.starts.push(opening.marker);
            (ctx.tableLabelEnds ??= new Map()).set(opening.marker, continuation.labelEnd);
          }
        }
        const known = ctx.tableEnds?.get(opening.marker);
        if (known !== undefined && known <= end && (!check || check.labelEnd >= known)) {
          if (!nested.length) afterNestedTable(known);
          // 闭合标记后可能还有跨行标签，仍按普通续行扫描行尾。
          cursor = scanLine(ctx, known, end);
          continue;
        }
        nested.push(opening.marker);
        attributes = true;
      }
    } else if (nested.length && char === "|" && next === "}") {
      (ctx.tableEnds ??= new Map()).set(nested.pop()!, marker + 2);
      if (!nested.length) afterNestedTable(marker + 2);
    } else if (nested.length && check && (char === "|" || char === "!")) {
      if (char === "|" && next === "-") attributes = true;
      else {
        scanCells(marker, check);
        continue;
      }
    } else if (!nested.length && (char === "|" || char === "!")) {
      closeBody(cursor);
      if (char === "|" && next === "}") {
        // 继承自外表的标签由外表负责表尾之后的文字。
        if (continuation?.labelEnd !== inherited) continueLabel(marker + 2, end);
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
      scanCells(marker);
      continue;
    }
    cursor = scanLine(ctx, marker, end, nested.length ? undefined : cell);
    if (attributes && check && cursor > check.labelEnd) discardLabel(check.starts);
  }
  // 所有未闭合的内表都延伸至当前容器末尾。
  for (const marker of nested) (ctx.tableEnds ??= new Map()).set(marker, end);
  if (nested.length) afterNestedTable(end);
  closeBody(end);
  closeRow(end);
  return node("table", start, end, children, {}, table.attributes);
}
