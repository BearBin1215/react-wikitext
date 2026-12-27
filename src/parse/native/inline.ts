import { content, node, text, type ScanContext, type Token } from "./context";

type SwitchContext = Pick<ScanContext, "config" | "source" | "close">;

/** 注释在开关生效前已被移除，两个下划线之间也可能含注释。 */
function underscorePairEnd(ctx: SwitchContext, start: number, end: number) {
  let next = start + 1;
  while (next < end && ctx.source.startsWith("<!--", next)) {
    const close = ctx.close(next);
    if (close === undefined || close > end) return undefined;
    next = close;
  }
  return next < end && ctx.source[next] === "_" ? next + 1 : undefined;
}

export function readBehaviorSwitch(ctx: SwitchContext, start: number, end: number) {
  const { source, config } = ctx;
  const wordStart = underscorePairEnd(ctx, start, end);
  if (!wordStart) return undefined;
  let stop = wordStart;
  let from = stop;
  let word = "";
  let close: number | undefined;
  while (stop + 1 < end) {
    if (source[stop] === "_") {
      close = underscorePairEnd(ctx, stop, end);
      if (close) break;
    }
    if (source.startsWith("<!--", stop)) {
      const comment = ctx.close(stop);
      if (comment === undefined || comment > end) return undefined;
      word += source.slice(from, stop);
      from = stop = comment;
    } else {
      if (source[stop] === "\n" || ctx.close(stop) !== undefined) return undefined;
      stop++;
    }
  }
  if (!close) return undefined;
  word += source.slice(from, stop);
  const lower = word.toLowerCase();
  const [insensitive, sensitive, aliases, exact] = config.doubleUnderscore;
  let name: string | undefined;
  if (insensitive.includes(lower)) name = Object.hasOwn(aliases, lower) ? aliases[lower] : lower;
  else if (sensitive.includes(word)) name = Object.hasOwn(exact, word) ? exact[word] : word;
  return name ? { name, wordStart, wordEnd: stop, end: close } : undefined;
}

export function quote(source: string, start: number, end: number): Token {
  let stop = start + 2;
  while (stop < end && source[stop] === "'") stop++;
  const length = stop - start;
  const width = length >= 5 ? 5 : length === 4 ? 3 : length;
  const from = stop - width;
  return node("quote", from, stop, [text(source, from, stop)], {
    bold: width !== 2,
    italic: width !== 3,
  });
}

function rulePrefix(ctx: ScanContext, start: number, end: number) {
  const colon = ctx.nextSeparator(start, end, ":");
  if (colon === undefined) return undefined;
  const arrow = ctx.nextSeparator(start, colon, "=>");
  const variant = arrow === undefined ? start : arrow + 2;
  if (!ctx.config.variants.includes(ctx.source.slice(variant, colon).trim())) return undefined;
  return { arrow, variant, colon };
}

export function converter(
  ctx: ScanContext,
  start: number,
  end: number,
  mode: "inline" | "pre" = "inline",
): Token | undefined {
  const close = ctx.close(start);
  if (!close || close > end) return undefined;
  const stop = close - 2;
  let from = start + 2;
  const pipe = ctx.nextSeparator(from, stop, "|");
  const values: Token[] = [];
  const children = [node("converter-flags", from, pipe ?? from, values)];
  // 转换器和标志容器各占一个节点。每个字段至少占容器与一项内容，空字段也保留文本。
  let minimum = 2;
  function field(type: string, left: number, right: number) {
    return node("converter-" + type, left, right, content(left, right, mode));
  }

  if (pipe !== undefined) {
    while (from <= pipe) {
      minimum += 2;
      ctx.requireNodes(minimum + 3); // 至少还有一条规则和它的目标字段。
      const to = ctx.nextSeparator(from, pipe, ";") ?? pipe;
      values.push(field("flag", from, to));
      from = to + 1;
    }
  }

  function addRule(to: number) {
    const prefix = rulePrefix(ctx, from, to);
    minimum += 3 + (prefix ? 2 : 0) + (prefix?.arrow !== undefined ? 2 : 0);
    ctx.requireNodes(minimum);
    const fields: Token[] = [];
    if (prefix) {
      const { arrow, variant, colon } = prefix;
      if (arrow !== undefined) fields.push(field("rule-from", from, arrow));
      fields.push(field("rule-variant", variant, colon));
    }
    fields.push(field("rule-to", prefix ? prefix.colon + 1 : from, to));
    children.push(node("converter-rule", from, to, fields));
    from = to + 1;
  }

  // 字符实体的分号属于正文。只在下一条变体规则或末尾空规则前断开。
  let previous = from;
  let pos = ctx.nextSeparator(from, stop, ";");
  while (pos !== undefined) {
    const next = ctx.nextSeparator(pos + 1, stop, ";");
    const entity = /&(?:#\d+|#x[\da-f]+|[a-z]\w*)$/iu.test(ctx.source.slice(previous, pos));
    if (!entity && (pos + 1 === stop || rulePrefix(ctx, pos + 1, next ?? stop))) addRule(pos);
    previous = pos + 1;
    pos = next;
  }
  addRule(stop);
  return node("converter", start, close, children);
}
