import { WikitextParseError } from "../../ast/errors";
import type { WikitextSyntaxNode, WikitextSyntaxRoot } from "../../ast/model";
import type { PositionIndex } from "../../ast/position";
import type { ParserConfig } from "../../configs/types";
import type { ScanInput } from "../factory";
import { scanBlock, splitListPrefix } from "./blocks";
import { content, node, text, type ScanContext, type ScanMode, type Token } from "./context";
import { behaviorSwitch, converter, quote } from "./inline";
import { scanLink, scanRedirect } from "./links";
import { createPairs } from "./pairs";
import { scanTable, tableOpening, type TableOpening } from "./tables";
import { hidden, scanTag } from "./tags";
import { scanTemplate } from "./templates";

function marker(ctx: ScanContext, i: number, end: number, mode: ScanMode): Token | undefined {
  const { source } = ctx;
  const char = source[i]!;
  const next = i + 1 < end ? source[i + 1] : undefined;
  if (char === "-" && next === "{")
    return converter(ctx, i, end, mode === "pre" ? "pre" : "inline");
  if (mode === "pre") return undefined;
  if (char === "<") return scanTag(ctx, i, end);
  if (char === "{" && next === "{") return scanTemplate(ctx, i, end);
  if (mode === "attribute") return undefined;
  if (char === "'" && next === "'") return quote(source, i, end);
  if (char === "_" && next === "_") return behaviorSwitch(ctx, i, end);
  if (char === "[" && (next === "[" || mode !== "link")) return scanLink(ctx, i, end);
  if (mode !== "link" && /[a-z]/iu.test(char) && (i === 0 || !/[\w]/u.test(source[i - 1]!)))
    return scanLink(ctx, i, end);
  return undefined;
}

/** 引用列表仅保留直接定义、注释和待展开的调用，其余区间整体隐藏。 */
function scanDefinitions(
  ctx: ScanContext,
  start: number,
  end: number,
  emit: (token: Token) => void,
) {
  const { source } = ctx;
  let pending = start;
  for (let i = start; i < end;) {
    const close = ctx.close(i);
    if (close === undefined || close > end) {
      i++;
      continue;
    }
    let token: Token | undefined;
    if (source[i] === "{") token = scanTemplate(ctx, i, end);
    if (source[i] === "<") {
      const tag = ctx.tag(i);
      if (source.startsWith("<!--", i) || (tag?.name === "ref" && tag.mode !== "html")) {
        token = scanTag(ctx, i, end);
      }
    }
    if (token) {
      if (pending < i) emit(hidden(source, pending, i));
      emit(token);
      pending = close;
    }
    i = close;
  }
  if (pending < end) emit(hidden(source, pending, end));
}

/** 各容器在同一坐标系中限定自己的行首、行内语法和结束位置。 */
function scanRange(
  ctx: ScanContext,
  start: number,
  end: number,
  mode: ScanMode,
  emit: (token: Token) => void,
) {
  if (mode === "references") return scanDefinitions(ctx, start, end, emit);
  const { source } = ctx;
  const blocks = mode === "block" || mode === "cell" || mode === "template" || mode === "poem";
  let pendingDefinitions = 0;
  let table: TableOpening | undefined;
  let lineStart = mode === "block" || mode === "poem";
  let plain = start;
  let i = start;
  while (i < end) {
    const char = source[i];
    let token: Token | undefined;
    if (i === 0 && mode === "block") token = scanRedirect(ctx, i, end);
    if (blocks && !token) {
      if (lineStart && (char === "{" || char === ":" || char === " " || char === "\t")) {
        table = tableOpening(ctx, i, end);
      }
      if (table && i === table.marker) {
        token = scanTable(ctx, i, end);
        table = undefined;
      } else if (table && i === table.indentStart && i < table.indentEnd) {
        token = node("dd", i, table.indentEnd, [text(source, i, table.indentEnd)]);
      } else if (lineStart && !(char === "=" && mode === "poem")) {
        token = scanBlock(ctx, i, end);
      }
      if (char === "\n") pendingDefinitions = 0;
      if (!token && pendingDefinitions && char === ":") {
        token = node("dd", i, i + 1, [text(source, i, i + 1)]);
        pendingDefinitions--;
      }
    }
    token ??= marker(ctx, i, end, mode);
    if (!token) {
      lineStart = char === "\n";
      i++;
      continue;
    }
    lineStart =
      source[token.end - 1] === "\n" ||
      (lineStart &&
        (token.type === "comment" ||
          token.type === "double-underscore" ||
          token.type === "noinclude" ||
          token.type === "include"));
    if (plain < token.start) emit(text(source, plain, token.start));
    if (token.type === "list") {
      pendingDefinitions = 0;
      for (const prefix of splitListPrefix(source, token)) {
        if (source[prefix.start] === ";") pendingDefinitions++;
        emit(prefix);
      }
    } else emit(token);
    plain = i = token.end;
  }
  if (plain < end || start === end) emit(text(source, plain, end));
}

function tooComplex(kind: string, limit: number): never {
  throw new WikitextParseError(
    "SOURCE_TOO_COMPLEX",
    "Syntax " + kind + " exceeds the limit of " + limit + ".",
  );
}

/** 只遍历当前标记已构造的固定字段。嵌套源码止于待扫描区间，空区间也会产生一个文本节点。 */
function minimumNodes(token: Token): number {
  const fields = token.children;
  if (!Array.isArray(fields)) return 2;
  let count = 1;
  for (let i = 0; i < fields.length; i++) count += minimumNodes(fields[i]!);
  return count;
}

export function scanSyntax(
  config: ParserConfig,
  context: ScanInput,
  positions: PositionIndex,
): WikitextSyntaxRoot {
  const { source, pageName, limits } = context;
  const { maxDepth, maxSyntaxNodes: maxNodes } = limits;
  const roots: WikitextSyntaxNode[] = [];
  const root = node("root", 0, source.length, content(0, source.length, "block"));
  const stack = [{ token: root, id: "0", depth: 0, output: roots }];
  // 标记一经接收即为其固定字段和待扫描区间预留预算，包括尚未压栈的同层标记。
  let remaining = maxNodes - minimumNodes(root);
  if (remaining < 0) tooComplex("node count", maxNodes);
  const ctx: ScanContext = {
    source,
    config,
    pageName,
    ...createPairs({ source, config }),
    requireNodes(minimum) {
      if (minimum > remaining) tooComplex("node count", maxNodes);
    },
  };
  while (stack.length) {
    const { token, id, depth, output } = stack.pop()!;
    if (depth > maxDepth) tooComplex("nesting depth", maxDepth);
    const range = [token.start, token.end] as const;
    const children: WikitextSyntaxNode[] = [];
    output.push({
      id,
      type: token.type,
      range,
      position: positions.position(range),
      props: token.props,
      attributes: token.attributes,
      children,
    });
    let fields = token.children;
    if (!Array.isArray(fields)) {
      const { start, end, mode } = fields;
      const tokens: Token[] = [];
      // 以本区间实际接收的子项替换预留的一项。已构造的固定字段出入栈时不再扣减。
      remaining++;
      scanRange(ctx, start, end, mode, (child) => {
        const count = minimumNodes(child);
        ctx.requireNodes(count);
        remaining -= count;
        tokens.push(child);
      });
      fields = tokens;
    }
    for (let i = fields.length - 1; i >= 0; i--) {
      stack.push({ token: fields[i]!, id: id + "." + i, depth: depth + 1, output: children });
    }
  }
  return roots[0] as WikitextSyntaxRoot;
}
