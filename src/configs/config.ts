import { WikitextParseError } from "../ast/errors";
import { isRecord, isStringArray } from "../shared/guards";
import { MEDIAWIKI_CONFIG } from "./mediawiki";
import type { ParserConfig } from "./types";

/** 站点配置的深层可选覆盖；数组与元组整体替换，对象逐字段合并。 */
export type ParserConfigOverrides = DeepPartial<ParserConfig>;

type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { readonly [Key in keyof T]?: DeepPartial<T[Key]> }
    : T;

function isDictionary(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Object.prototype.toString.call(value) === "[object Object]";
}

function mergeOverrides(base: unknown, overrides: unknown): unknown {
  if (!isDictionary(base) || !isDictionary(overrides)) {
    return overrides;
  }
  const merged: Record<string, unknown> = Object.assign(Object.create(null), base);
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      continue;
    }
    merged[key] = Object.hasOwn(base, key) ? mergeOverrides(base[key], value) : value;
  }
  return merged;
}

function invalid(field: string): never {
  throw new WikitextParseError(
    "INVALID_CONFIG",
    `Invalid parser config: "${field}" is missing or malformed.`,
  );
}

/** 站点可以仅配置行为开关别名表。保留显式列表，仅从别名表补齐空列表。 */
function normalizeDoubleUnderscore(config: ParserConfig): void {
  const [insensitive, sensitive, insensitiveMap, sensitiveMap] = config.doubleUnderscore;
  if (!insensitive.length) config.doubleUnderscore[0] = Object.keys(insensitiveMap);
  if (!sensitive.length) config.doubleUnderscore[1] = Object.keys(sensitiveMap);
}

function isStringPairList(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (const pair of value) {
    if (!isStringArray(pair) || pair.length !== 2) return false;
  }
  return true;
}

function isStringMap(value: unknown): boolean {
  return isDictionary(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function validateHtml(config: ParserConfig): void {
  if (!Array.isArray(config.html) || config.html.length !== 3) {
    invalid("html");
  }
  for (const group of config.html) {
    if (!isStringArray(group)) {
      invalid("html");
    }
  }
}

function validateParserFunction(config: ParserConfig): void {
  const value = config.parserFunction as readonly unknown[];
  if (!Array.isArray(value) || value.length !== 4) {
    invalid("parserFunction");
  }
  if (!isStringMap(value[0]) || !isStringMap(value[1])) {
    invalid("parserFunction");
  }
  if (!isStringArray(value[2]) || !isStringArray(value[3])) {
    invalid("parserFunction");
  }
}

function validateDoubleUnderscore(config: ParserConfig): void {
  const value = config.doubleUnderscore as readonly unknown[];
  if (!Array.isArray(value) || value.length !== 4) {
    invalid("doubleUnderscore");
  }
  if (!isStringArray(value[0]) || !isStringArray(value[1])) {
    invalid("doubleUnderscore");
  }
  if (!isStringMap(value[2]) || !isStringMap(value[3])) {
    invalid("doubleUnderscore");
  }
}

/**
 * 校验站点配置并返回深拷贝；缺失的可选字段会在这里补齐。
 * 元组字段逐项校验，避免坏配置推迟到解析器内部才抛出原生 TypeError。
 * @param config 站点配置，默认使用内置的 MediaWiki 配置。
 */
export function normalizeConfig(config: ParserConfig = MEDIAWIKI_CONFIG): ParserConfig {
  if (!isDictionary(config)) {
    invalid("config");
  }
  validateHtml(config);
  validateParserFunction(config);
  validateDoubleUnderscore(config);
  if (
    !isStringMap(config.namespaces) ||
    Object.keys(config.namespaces).some(
      (id) => !Number.isSafeInteger(Number(id)) || String(Number(id)) !== id,
    )
  ) {
    invalid("namespaces");
  }
  if (!isDictionary(config.nsid) || !Object.values(config.nsid).every(Number.isSafeInteger)) {
    invalid("nsid");
  }
  for (const field of [
    "ext",
    "functionHook",
    "variable",
    "interwiki",
    "redirection",
    "variants",
  ] as const) {
    if (!isStringArray(config[field])) invalid(field);
  }
  if (typeof config.protocol !== "string") invalid("protocol");
  if (!isStringMap(config.img)) invalid("img");
  if (config.excludes !== undefined && !isStringArray(config.excludes)) invalid("excludes");
  if (config.capitalLinks !== undefined && typeof config.capitalLinks !== "boolean") {
    invalid("capitalLinks");
  }
  for (const field of ["articlePath", "server"] as const) {
    if (config[field] !== undefined && typeof config[field] !== "string") invalid(field);
  }
  for (const field of ["conversionTable", "redirects"] as const) {
    if (config[field] !== undefined && !isStringPairList(config[field])) invalid(field);
  }

  const cloned = structuredClone(config);
  cloned.excludes ??= [];
  normalizeDoubleUnderscore(cloned);
  return cloned;
}

/**
 * 以内置 MediaWiki 配置为基线，深层合并覆盖字段并返回校验过的副本。
 * 对象字段（例如 `namespaces`、`nsid`）按字段合并；数组与元组整体替换。
 * @param overrides 需要覆盖的站点配置字段。
 */
export function createMediaWikiConfig(overrides: ParserConfigOverrides = {}): ParserConfig {
  if (!isDictionary(overrides)) {
    invalid("overrides");
  }
  const merged = mergeOverrides(MEDIAWIKI_CONFIG, overrides);
  return normalizeConfig(merged as ParserConfig);
}
