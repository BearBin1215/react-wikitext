import { content, node, pipeSeparators, type ScanContext, type Token } from "./context";
import { fieldName } from "../../lexical/template";
import { functionAlias, isModifier } from "./names";
import { title } from "./title";

function part(ctx: ScanContext, type: string, start: number, end: number) {
  const children = ctx.callsOnly && start === end ? [] : content(start, end, "template");
  return node(type, start, end, children);
}

function argument(ctx: ScanContext, start: number, end: number, separators: number[]): Token {
  let from = start + 3;
  const children = [...separators, end - 3].map((stop, index) => {
    const field = part(
      ctx,
      index === 0 ? "arg-name" : index === 1 ? "arg-default" : "hidden",
      from,
      stop,
    );
    from = stop + 1;
    return field;
  });
  return node("arg", start, end, children);
}

/** 配对索引已排除注释、原样标签内的花括号。遇到内层调用就停止，避免处理其完整源码。 */
function namedParameterProps(ctx: ScanContext, start: number, end: number): Token["props"] {
  for (let i = start; i < end; i++) {
    if (ctx.source[i] === "{" && ctx.braces(i) && ctx.close(i)! <= end)
      return { dynamic: true, anon: false };
  }
  return { name: fieldName(ctx.source.slice(start, end)), anon: false };
}

/** 匿名参数单独编号。只有允许命名参数的调用才把同层等号作为分隔符。 */
function parameters(ctx: ScanContext, boundaries: number[], magic: string | undefined): Token[] {
  const children: Token[] = [];
  let anonymous = 0;
  for (let i = 1; i < boundaries.length; i++) {
    const start = boundaries[i - 1]! + 1;
    const end = boundaries[i]!;
    if (magic === "invoke" && i <= 2) {
      children.push(part(ctx, i === 1 ? "invoke-module" : "invoke-function", start, end));
      continue;
    }
    const named =
      !magic || (i > 1 && (magic === "switch" || magic === "invoke" || magic === "tag"));
    const eq = named ? ctx.templateContext.nextSeparator(start, end, "=") : undefined;
    const props =
      eq === undefined
        ? { name: String(++anonymous), anon: true }
        : namedParameterProps(ctx, start, eq);
    const key =
      eq === undefined
        ? node("parameter-key", start, start)
        : part(ctx, "parameter-key", start, eq);
    const value = part(ctx, "parameter-value", eq === undefined ? start : eq + 1, end);
    children.push(node("parameter", start, end, [key, value], props));
  }
  return children;
}

/** 正文恢复只需判断调用头是否合法，不能提前构造参数或消耗语法预算。 */
export function templateHeader(ctx: ScanContext["templateContext"], from: number, first: number) {
  const { source, config } = ctx;
  let colon = ctx.nextSeparator(from, first, ":");
  let modifier = "";
  if (colon !== undefined && isModifier(config, source.slice(from, colon))) {
    modifier = source.slice(from, colon + 1);
    from = colon + 1;
    colon = ctx.nextSeparator(from, first, ":");
  }
  const alias = functionAlias(ctx, from, colon ?? first);
  const magic =
    alias && (colon !== undefined ? config.functionHook : config.variable).includes(alias)
      ? alias
      : undefined;
  const nameEnd = magic && colon !== undefined ? colon : first;
  if (!magic) {
    const raw = source.slice(from, nameEnd).trimStart();
    if (!raw || raw.startsWith("#")) return undefined;
  }
  const target = magic ? undefined : title(ctx, from, nameEnd, "template");
  const name = magic ?? target?.name;
  if (!name && !target?.nameParts) return undefined;
  return { from, nameEnd, name, target, modifier, magic, colon };
}

export function scanTemplate(ctx: ScanContext, start: number, end: number): Token | undefined {
  const width = ctx.braces(start);
  const close = ctx.close(start);
  if (!width || close === undefined || close > end) return undefined;
  const stop = close - width;
  const separators = pipeSeparators(ctx.templateContext, start + width, stop);
  // 展开只需要字段的范围，正文还需为每个待扫描区间至少预留一个子节点。
  const fieldCost = ctx.callsOnly ? 1 : 2;
  if (width === 3) {
    ctx.requireNodes(1 + fieldCost * (separators.length + 1));
    return argument(ctx, start, close, separators);
  }
  const header = templateHeader(ctx.templateContext, start + width, separators[0] ?? stop);
  if (!header) return undefined;
  const { from, nameEnd, name, target, modifier, magic, colon } = header;
  if (magic && colon !== undefined) separators.unshift(colon);
  // 普通实参比模块与函数字段多一个参数容器和一个键。
  const invokeFields = magic === "invoke" ? Math.min(2, separators.length) : 0;
  ctx.requireNodes(1 + fieldCost + (2 + fieldCost) * separators.length - 2 * invokeFields);
  separators.push(stop);
  const type = magic ? "magic-word" : "template";
  const field = part(ctx, type + "-name", from, nameEnd);
  const children = [field, ...parameters(ctx, separators, magic)];
  const props: Token["props"] = { modifier };
  if (target?.nameParts) {
    if (!ctx.callsOnly) field.nameParts = target.nameParts;
    props.dynamic = true;
  } else if (name) props.name = name;
  if (!ctx.callsOnly && target?.prefix) props.namespace = target.prefix;
  return node(type, start, close, children, props);
}
