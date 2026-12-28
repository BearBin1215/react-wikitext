import { WikitextParseError } from "../../core/errors";
import { protectsExpansion } from "../../lexical/tags";
import type { SyntaxRecord, SyntaxRootRecord, WikitextSyntaxRoot } from "../../syntax/model";
import type { WikitextPosition } from "../../core/source/types";
import type { PositionIndex } from "../../core/source/position";
import type { ParserConfig } from "../../site/types";
import type { ScanInput } from "../factory";
import { inheritsToc } from "../tocScope";
import { scanBlock, splitListPrefix } from "./blocks";
import {
  content,
  node,
  text,
  type PendingRange,
  type ScanContext,
  type ScanMode,
  type Token,
} from "./context";
import { converter, quote, readBehaviorSwitch } from "./inline";
import { scanLink, scanRedirect } from "./links";
import { createPairs } from "./pairs";
import { scanTable, tableOpening, type TableOpening } from "./tables";
import { hidden, scanTag } from "./tags";
import { scanTemplate } from "./templates";

const BARE_START = /(?<![\p{L}\p{N}_])/uy;

/** 预读开关时跳过标签及注释，避免把网址内部的注释当作地址终点。 */
function nextToc(ctx: ScanContext, start: number, end: number) {
  const { source } = ctx;
  for (let i = start; i < end; i++) {
    if (source[i] === "<") {
      const stop = ctx.close(i);
      if (stop !== undefined && stop <= end) i = stop - 1;
    } else if (source[i] === "_") {
      const control = readBehaviorSwitch(ctx, i, end);
      if (control?.name.toLowerCase() === "toc") return i;
      if (control) i = control.end - 1;
    }
  }
  return Infinity;
}

function marker(
  ctx: ScanContext,
  i: number,
  end: number,
  mode: ScanMode,
  previousEnd: number,
): Token | undefined {
  const { source } = ctx;
  const char = source[i]!;
  const next = i + 1 < end ? source[i + 1] : undefined;
  if (char === "-" && next === "{")
    return converter(ctx, i, end, mode === "pre" ? "pre" : "inline");
  if (mode === "pre") return undefined;
  if (char === "<") return scanTag(ctx, i, end);
  const target = mode === "link-target" || mode === "link-target-switches";
  if (char === "{" && next === "{") {
    const call = scanTemplate(ctx, i, end);
    if (call || !target) return call;
    // 未注册的调用也会保护内部的 #、竖线和百分号。保留其子项供展开阶段读取。
    const close = ctx.close(i);
    if (close !== undefined && close <= end && ctx.braces(i) === 2)
      return node("unparsed-call", i, close, content(i + 2, close - 2, "link"));
  }
  // 重定向和画廊的目标不执行正文开关；普通内链只识别标题扫描时生效的开关。
  if (mode === "attribute" || mode === "link-target") return undefined;
  if (char === "_") {
    const control = readBehaviorSwitch(ctx, i, end);
    if (!control) return undefined;
    const { wordStart, wordEnd, name } = control;
    return node("double-underscore", i, control.end, [text(source, wordStart, wordEnd)], { name });
  }
  if (target) return undefined;
  if (char === "'" && next === "'") return quote(source, i, end);
  if (char === "[" && (next === "[" || mode !== "link")) return scanLink(ctx, i, end);
  if (mode !== "link" && /[a-z]/iu.test(char)) {
    BARE_START.lastIndex = previousEnd;
    if (BARE_START.test(source)) return scanLink(ctx, i, end);
  }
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
      const ref = tag?.name === "ref" && tag.mode !== "html";
      if (ctx.callsOnly) {
        if (ref) scanCallRange(ctx, tag.after, tag.innerEnd, emit);
      } else if (ref || source.startsWith("<!--", i)) token = scanTag(ctx, i, end);
    }
    if (token) {
      if (!ctx.callsOnly && pending < i) emit(hidden(source, pending, i));
      emit(token);
      pending = close;
    }
    i = close;
  }
  if (!ctx.callsOnly && pending < end) emit(hidden(source, pending, end));
}

interface ScanRange extends PendingRange {
  pendingDefinitions?: number;
  table?: TableOpening;
  lineStart?: boolean;
  previousEnd?: number;
}

/** 在完整标记之后暂停，恢复时无需保留已交付的文本或重新检查行首。 */
function scanRange(
  ctx: ScanContext,
  range: ScanRange,
  emit: (token: Token) => void,
): ScanRange | void {
  const { start, end, mode } = range;
  if (mode === "references") return scanDefinitions(ctx, start, end, emit);
  const { source } = ctx;
  if (ctx.toc && ctx.toc.offset < start) ctx.toc.offset = nextToc(ctx, start, ctx.toc.end);
  const blocks = mode === "block" || mode === "cell" || mode === "template" || mode === "poem";
  // 注释及行为开关两侧的文字相邻，裸链接的词首边界取前一个可见字符。
  let {
    pendingDefinitions = 0,
    table,
    lineStart = mode === "block" || mode === "poem",
    previousEnd = start,
  } = range;
  let plain = start;
  let i = start;
  while (i < end) {
    const char = source[i];
    const parts = ctx.linkParts;
    let token = parts?.get(i);
    if (parts && token && token.end <= end) {
      parts.delete(i);
      if (!parts.size) ctx.linkParts = undefined;
    } else token = undefined;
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
      } else if (lineStart) {
        token = scanBlock(ctx, i, end, mode);
      }
      if (char === "\n") pendingDefinitions = 0;
      if (!token && pendingDefinitions && char === ":") {
        token = node("dd", i, i + 1, [text(source, i, i + 1)]);
        pendingDefinitions--;
      }
    }
    token ??= marker(ctx, i, end, mode, previousEnd);
    if (!token) {
      lineStart = char === "\n";
      previousEnd = ++i;
      continue;
    }
    if (token.type === "double-underscore") {
      if (ctx.toc?.offset === i) {
        ctx.toc.offset = Infinity;
        previousEnd = 0;
      }
    } else if (token.type !== "comment") previousEnd = token.end;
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
    // 候选在当前标记内。先处理子树，再跳过属性等未产生正文开关的区间。
    if (i < end && ctx.toc && ctx.toc.offset < i)
      return { start: i, end, mode, pendingDefinitions, table, lineStart, previousEnd };
  }
  if (plain < end) emit(text(source, plain, end));
}

/** 调用之间的原文由求值器按区间复制。只需进入可展开的标签正文与普通 HTML 属性。 */
function scanCallRange(ctx: ScanContext, start: number, end: number, emit: (token: Token) => void) {
  const { source } = ctx;
  for (let i = start; i < end;) {
    if (source[i] === "{" && source[i + 1] === "{") {
      const call = scanTemplate(ctx, i, end);
      if (call) {
        emit(call);
        i = call.end;
        continue;
      }
    } else if (source[i] === "<") {
      const stop = ctx.close(i);
      if (stop !== undefined && stop <= end) {
        const tag = ctx.tag(i);
        if (tag && protectsExpansion(tag.mode)) {
          emit(node("ext", i, stop, [], { name: tag.name }));
        } else if (tag?.mode === "references") {
          scanDefinitions(ctx, tag.after, tag.innerEnd, emit);
        } else if (tag?.mode === "html" && tag.name !== "meta" && tag.name !== "link") {
          i = tag.attrsStart;
          continue;
        } else if (tag && tag.mode !== "include" && tag.after < tag.innerEnd) {
          i = tag.after;
          continue;
        }
        i = stop;
        continue;
      }
    }
    i++;
  }
}

function tooComplex(kind: string, limit: number): never {
  throw new WikitextParseError(
    "SOURCE_TOO_COMPLEX",
    "Syntax " + kind + " exceeds the limit of " + limit + ".",
  );
}

/** 只遍历当前标记已构造的固定字段。仅正文路径保证每个待扫描区间至少生成一个子项。 */
function minimumNodes(token: Token, pendingCost: number): number {
  const fields = token.children;
  if (!Array.isArray(fields)) return 1 + pendingCost;
  let count = 1;
  for (let i = 0; i < fields.length; i++) count += minimumNodes(fields[i]!, pendingCost);
  return count;
}

export function scanCalls(config: ParserConfig, context: ScanInput): SyntaxRootRecord {
  return scanRecords(config, context, true);
}

export function scanSyntax(
  config: ParserConfig,
  context: ScanInput,
  positions: PositionIndex,
): WikitextSyntaxRoot;
export function scanSyntax(config: ParserConfig, context: ScanInput): SyntaxRootRecord;
export function scanSyntax(
  config: ParserConfig,
  context: ScanInput,
  positions?: PositionIndex,
): SyntaxRootRecord {
  return scanRecords(config, context, false, positions);
}

function scanRecords(
  config: ParserConfig,
  context: ScanInput,
  callsOnly: boolean,
  positions?: PositionIndex,
): SyntaxRootRecord {
  const { source, pageName, limits } = context;
  const { maxDepth, maxSyntaxNodes: maxNodes } = limits;
  const roots: SyntaxRecord[] = [];
  const root = node(
    "root",
    0,
    source.length,
    callsOnly && !source ? [] : content(0, source.length, "block"),
  );
  if (!callsOnly && config.capitalLinks === false) root.props.capitalLinks = false;
  let nextId = 0;
  type Frame = {
    depth: number;
    output: SyntaxRecord[];
    toc?: ScanContext["toc"];
  } & ({ token: Token } | { resume: ScanRange });
  const stack: Frame[] = [{ token: root, depth: 0, output: roots }];
  // 标记一经接收即为其固定字段和待扫描区间预留预算，包括尚未压栈的同层标记。
  const pendingCost = callsOnly ? 0 : 1;
  let remaining = maxNodes - minimumNodes(root, pendingCost);
  if (remaining < 0) tooComplex("node count", maxNodes);
  const ctx: ScanContext = {
    source,
    config,
    pageName,
    callsOnly,
    ...createPairs({ source, config, pageName, callsOnly }),
    requireNodes(minimum) {
      if (minimum > remaining) tooComplex("node count", maxNodes);
    },
  };
  const tokens: Token[] = [];
  const emit = (child: Token) => {
    const count = minimumNodes(child, pendingCost);
    ctx.requireNodes(count);
    remaining -= count;
    tokens.push(child);
  };
  function enqueue(fields: Token[], depth: number, output: SyntaxRecord[]) {
    for (let i = fields.length - 1; i >= 0; i--) {
      stack.push({ token: fields[i]!, depth: depth + 1, output, toc: ctx.toc });
    }
  }
  function read(range: ScanRange, depth: number, output: SyntaxRecord[]) {
    tokens.length = 0;
    if (callsOnly) scanCallRange(ctx, range.start, range.end, emit);
    else {
      const resume = scanRange(ctx, range, emit);
      if (resume) stack.push({ resume, depth, output, toc: ctx.toc });
    }
    enqueue(tokens, depth, output);
  }
  while (stack.length) {
    const frame = stack.pop()!;
    const { depth, output, toc } = frame;
    ctx.toc = toc;
    if ("resume" in frame) {
      read(frame.resume, depth, output);
      continue;
    }
    const { token } = frame;
    if (depth > maxDepth) tooComplex("nesting depth", maxDepth);
    const range = [token.start, token.end] as const;
    const children: SyntaxRecord[] = [];
    // 每个节点都经过这里，按需写入可选字段，避免为对象展开创建临时对象。
    const record: SyntaxRecord & { position?: WikitextPosition; nameParts?: Token["nameParts"] } = {
      id: (nextId++).toString(36),
      type: token.type,
      range,
      props: token.props,
      attributes: token.attributes,
      children,
    };
    if (positions) record.position = positions.position(range);
    if (token.nameParts) record.nameParts = token.nameParts;
    output.push(record);
    if (ctx.toc && !inheritsToc(token.type)) ctx.toc = undefined;
    const fields = token.children;
    if (Array.isArray(fields)) enqueue(fields, depth, children);
    else {
      const { start, end } = fields;
      if (
        !callsOnly &&
        (token === root ||
          (token.type === "ext-inner" &&
            (token.props.name === "poem" || token.props.name === "ref")))
      )
        ctx.toc = /_(?:_|<!--)/u.test(source.slice(start, end)) ? { offset: -1, end } : undefined;
      // 以本区间实际接收的子项替换预留额度。已构造的固定字段出入栈时不再扣减。
      remaining += pendingCost;
      read(fields, depth, children);
    }
  }
  return roots[0] as SyntaxRootRecord;
}
