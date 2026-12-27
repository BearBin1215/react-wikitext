import type { WikitextNode } from "../../ast/model";
import type { SyntaxRecord } from "../../syntax/model";
import type { NormalizeContext } from "./context";
import { childOfType, syntaxRaw, syntaxText } from "./fields";

/** 从语法节点截取文本时需记录起点，以便裁剪后仍能定位源码。 */
export type SyntaxPiece =
  | {
      readonly kind: "syntax";
      readonly syntax: SyntaxRecord;
      readonly text: string;
      readonly start: number;
    }
  | { readonly kind: "syntax"; readonly syntax: SyntaxRecord };

export type InlinePiece =
  | SyntaxPiece
  | { readonly kind: "generated"; readonly text: string }
  | { readonly kind: "node"; readonly node: WikitextNode };

export function isTextSyntaxPiece(
  piece: InlinePiece,
): piece is Extract<InlinePiece, { readonly kind: "syntax"; readonly text: string }> {
  return piece.kind === "syntax" && "text" in piece;
}

export function syntaxPiece(syntax: SyntaxRecord): SyntaxPiece {
  return syntax.type === "text"
    ? { kind: "syntax", syntax, text: syntaxText(syntax), start: syntax.range[0] }
    : { kind: "syntax", syntax };
}

/** 无标志时只接受单段正文，R 标志则将整组规则视为原文。 */
export function protectedPieces(
  context: NormalizeContext,
  syntax: SyntaxRecord,
): SyntaxPiece[] | undefined {
  const [flags, ...rules] = syntax.children;
  const firstRule = rules[0];
  if (flags?.type !== "converter-flags" || firstRule?.type !== "converter-rule") return undefined;

  if (flags.children.length === 0) {
    const [body] = firstRule.children;
    return rules.length === 1 &&
      firstRule.children.length === 1 &&
      body?.type === "converter-rule-to"
      ? body.children.map(syntaxPiece)
      : undefined;
  }
  if (syntaxRaw(context, flags).trim() !== "R") return undefined;

  // 解析器将 =>、: 和 ; 留在字段之间，按源码区间补回分隔符。
  const pieces: SyntaxPiece[] = [];
  let cursor = firstRule.range[0];
  for (const rule of rules) {
    for (const field of rule.children) {
      if (cursor < field.range[0]) {
        pieces.push({
          kind: "syntax",
          syntax,
          text: context.source.slice(cursor, field.range[0]),
          start: cursor,
        });
      }
      for (const child of field.children) pieces.push(syntaxPiece(child));
      cursor = field.range[1];
    }
  }
  return pieces;
}

/** 顺序即嵌套顺序。i 表示斜体，b 表示粗体。 */
export type QuoteState = "" | "i" | "b" | "ib" | "bi";

interface QuoteEvent {
  readonly kind: "quote";
  state: QuoteState;
  /** 行尾孤立的五连撇号没有正文时不生成空格式。 */
  optional?: boolean;
}

export interface ExternalLabel {
  readonly kind: "external";
  readonly syntax: SyntaxRecord;
  readonly label: SyntaxRecord;
  readonly events: InlineEvent[];
}

export type InlineEvent = InlinePiece | QuoteEvent | ExternalLabel;

type Width = 2 | 3 | 5;
interface Run {
  width: Width;
  readonly event: QuoteEvent;
  /** 仅修改本次构建的候选文字，保留原始语法树和每段字面撇号的起点。 */
  readonly parts: { text: string }[];
  readonly priority: number;
}

function afterRun(before: QuoteState, width: Width, next?: Width): QuoteState {
  if (width === 5) {
    if (!before) return next === 2 || !next ? "bi" : "ib";
    return before === "b" ? "i" : before === "i" ? "b" : "";
  }
  if (width === 2) {
    if (before.length === 2) return "b";
    return before === "i" ? "" : before === "b" ? "bi" : "i";
  }
  if (before.length === 2) return "i";
  return before === "b" ? "" : before === "i" ? "ib" : "b";
}

/** 粗斜体标记均为奇数时，只把优先级最高的首组三连撇号改成字面撇号和斜体。 */
function resolveLine(runs: Run[], state: QuoteState = "") {
  let bold = false;
  let italic = false;
  let candidate: Run | undefined;
  for (const run of runs) {
    if (run.width !== 2) bold = !bold;
    if (run.width !== 3) italic = !italic;
    if (run.width === 3 && (!candidate || candidate.priority < run.priority)) candidate = run;
  }
  if (bold && italic && candidate) candidate.width = 2;
  for (const [index, run] of runs.entries()) {
    let trim = run.width;
    for (let i = run.parts.length - 1; i >= 0 && trim; i--) {
      const part = run.parts[i]!;
      const take = Math.min(part.text.length, trim);
      part.text = part.text.slice(0, -take);
      trim -= take;
    }
    const next = runs[index + 1]?.width;
    if (!state && run.width === 5 && !next) run.event.optional = true;
    state = run.event.state = afterRun(state, run.width, next);
  }
  runs.length = 0;
}

function transparent(context: NormalizeContext, syntax: SyntaxRecord): boolean {
  return (
    syntax.type === "comment" ||
    syntax.type === "category" ||
    syntax.type === "include" ||
    syntax.type === "noinclude" ||
    (syntax.type === "double-underscore" && !context.explicitTocs.has(syntax))
  );
}

/** 行内有效文字先合并被注释等隐藏标记隔开的撇号。外链标签参与同一行的消歧，地址和内链标签不参与。 */
export function inlineEvents(
  context: NormalizeContext,
  pieces: readonly InlinePiece[],
  quoteLinesEnd: boolean,
  initial: QuoteState,
): readonly InlineEvent[] {
  if (
    !pieces.some(
      (piece) =>
        piece.kind === "syntax" &&
        (piece.syntax.type === "quote" ||
          piece.syntax.type === "converter" ||
          piece.syntax.type === "ext-link" ||
          ("text" in piece && piece.text.endsWith("'"))),
    )
  )
    return pieces;

  const runs: Run[] = [];
  let suffix = "";
  let length = 0;
  let start = 0;
  let parts: Run["parts"] = [];
  function add(
    events: InlineEvent[],
    syntax: SyntaxRecord,
    offset: number,
    count: number,
    prefix = "",
  ) {
    if (length === 0) start = offset;
    length += count;
    const part = {
      kind: "syntax" as const,
      syntax,
      start: offset - prefix.length,
      text: prefix + "'".repeat(count),
    };
    events.push(part);
    parts.push(part);
  }
  function flush(events: InlineEvent[]) {
    if (!length) return;
    if (length === 1) {
      suffix = suffix.slice(-1) + "'";
    } else {
      const width = length >= 5 ? 5 : length === 2 ? 2 : 3;
      // 标题、列表和缩进预格式行在进入行内归一化前可能已裁掉前导空格。
      if (suffix.length < 2 && context.source[start - suffix.length - 1] === " ")
        suffix = " " + suffix;
      if (length === 4) suffix = suffix.slice(-1) + "'";
      // 站点按字节检查前两位，只有空格后的单字节字符优先。
      const single = suffix.at(-2) === " " && suffix.charCodeAt(1) < 128;
      const priority = suffix.endsWith(" ") ? 1 : single ? 3 : 2;
      const event: QuoteEvent = { kind: "quote", state: "" };
      runs.push({ width, parts, priority, event });
      events.push(event);
      suffix = "";
    }
    length = 0;
    parts = [];
  }
  function text(value: string) {
    const newline = quoteLinesEnd ? value.lastIndexOf("\n") : -1;
    if (newline >= 0) {
      resolveLine(runs);
      suffix = "";
    }
    suffix = (suffix + value.slice(Math.max(newline + 1, value.length - 2))).slice(-2);
  }
  function visit(events: InlineEvent[], piece: InlinePiece) {
    if (piece.kind === "syntax") {
      const { syntax } = piece;
      if (transparent(context, syntax)) {
        events.push(piece);
        return;
      }
      if (syntax.type === "quote") {
        const { bold, italic } = syntax.props;
        if (bold || italic) add(events, syntax, syntax.range[0], bold && italic ? 5 : bold ? 3 : 2);
        return;
      }
      if (isTextSyntaxPiece(piece)) {
        const value = piece.text;
        let from = 0;
        if (length && value.startsWith("'")) {
          while (value[from] === "'") from++;
          add(events, syntax, piece.start, from);
          if (from === value.length) return;
        }
        flush(events);
        let to = value.length;
        while (to > from && value[to - 1] === "'") to--;
        const body = value.slice(from, to);
        if (body) text(body);
        if (to < value.length) add(events, syntax, piece.start + to, value.length - to, body);
        else events.push(from === 0 ? piece : { ...piece, text: body, start: piece.start + from });
        return;
      }
      if (syntax.type === "converter") {
        const children = protectedPieces(context, syntax);
        if (children) {
          flush(events);
          for (const child of children) visit(events, child);
          flush(events);
          return;
        }
      }
      if (syntax.type === "ext-link") {
        const label = childOfType(syntax, "ext-link-text");
        if (label) {
          flush(events);
          suffix = context.source[label.range[0] - 1] === " " ? " " : "";
          const nested: InlineEvent[] = [];
          for (const child of label.children) visit(nested, syntaxPiece(child));
          flush(nested);
          events.push({ kind: "external", syntax, label, events: nested });
          suffix = "]";
          return;
        }
      }
    }
    flush(events);
    if (piece.kind === "generated") text(piece.text);
    else {
      if (quoteLinesEnd && piece.kind === "node" && piece.node.type === "lineBreak")
        resolveLine(runs);
      suffix = "";
    }
    events.push(piece);
  }
  const events: InlineEvent[] = [];
  for (const piece of pieces) visit(events, piece);
  flush(events);
  resolveLine(runs, initial);
  return events;
}
