import type { ParserConfig } from "../../configs/types";
import type { ScanContext } from "./context";

const nameLimits = new WeakMap<ParserConfig, number>();

/** 按站点词表限定查找长度。未识别的嵌套调用可能使每一层的名称都包含内层全文。 */
function nameLimit(config: ParserConfig): number {
  const cached = nameLimits.get(config);
  if (cached !== undefined) return cached;
  const [insensitive, sensitive, messages, substitutions] = config.parserFunction;
  let limit = 0;
  for (const names of [Object.keys(insensitive), Object.keys(sensitive), messages, substitutions]) {
    for (const name of names) limit = Math.max(limit, name.length);
  }
  nameLimits.set(config, limit);
  return limit;
}

export function isModifier(config: ParserConfig, raw: string): boolean {
  const word = raw.trim();
  if (word.length > nameLimit(config)) return false;
  const [, , messages, substitutions] = config.parserFunction;
  const lower = word.toLowerCase();
  return messages.includes(lower) || substitutions.includes(lower);
}

/** 参数键移除注释后保留完整名称，长度不受词表限制。 */
export function fieldName(raw: string): string {
  return raw.replace(/<!--[\s\S]*?-->/gu, "").trim();
}

/** 只读取仍有可能命中别名的可见前缀。注释和首尾空白不占用名称长度。 */
export function functionAlias(ctx: ScanContext, start: number, end: number): string | undefined {
  const { config, source } = ctx;
  const limit = nameLimit(config);
  let word = "";
  for (let i = start; i < end; i++) {
    const char = source[i]!;
    if (char === "<" && source.startsWith("<!--", i)) {
      const stop = ctx.close(i);
      if (stop !== undefined && stop <= end) {
        i = stop - 1;
        continue;
      }
    }
    if ((!word || word.length === limit) && /\s/u.test(char)) continue;
    if (word.length === limit) return undefined;
    word += char;
  }
  word = word.trimEnd();
  const [insensitive, sensitive] = config.parserFunction;
  if (Object.hasOwn(sensitive, word)) return sensitive[word];
  const lower = word.toLowerCase();
  return Object.hasOwn(insensitive, lower) ? insensitive[lower] : undefined;
}
