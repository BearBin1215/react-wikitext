import { WikitextParseError } from "../core/errors";
import { isRecord, isStringArray } from "../core/guards";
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

function isStringMap(value: unknown): boolean {
  return isDictionary(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isTuple(value: unknown, ...checks: ((part: unknown) => boolean)[]): boolean {
  return (
    Array.isArray(value) &&
    value.length === checks.length &&
    checks.every((check, index) => check(value[index]))
  );
}

/** 校验站点配置，并在深拷贝中补齐默认值。 */
export function normalizeConfig(config: ParserConfig = MEDIAWIKI_CONFIG): ParserConfig {
  if (!isDictionary(config)) {
    invalid("config");
  }
  if (!isTuple(config.html, isStringArray, isStringArray, isStringArray)) invalid("html");
  if (!isTuple(config.parserFunction, isStringMap, isStringMap, isStringArray, isStringArray))
    invalid("parserFunction");
  if (!isTuple(config.doubleUnderscore, isStringArray, isStringArray, isStringMap, isStringMap))
    invalid("doubleUnderscore");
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
  for (const field of ["ext", "functionHook", "variable", "redirection", "variants"] as const) {
    if (!isStringArray(config[field])) invalid(field);
  }
  if (typeof config.protocol !== "string") invalid("protocol");
  if (!isStringMap(config.img)) invalid("img");
  if (config.excludes !== undefined && !isStringArray(config.excludes)) invalid("excludes");
  if (config.capitalLinks !== undefined && typeof config.capitalLinks !== "boolean") {
    invalid("capitalLinks");
  }
  if (
    config.contentLanguage !== undefined &&
    (typeof config.contentLanguage !== "string" ||
      !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u.test(config.contentLanguage))
  ) {
    invalid("contentLanguage");
  }
  if (config.subpageNamespaces !== undefined) {
    if (!Array.isArray(config.subpageNamespaces)) invalid("subpageNamespaces");
    for (const id of config.subpageNamespaces)
      if (!Number.isSafeInteger(id)) invalid("subpageNamespaces");
  }
  if (
    config.linkTrail !== undefined &&
    (typeof config.linkTrail !== "string" || /[^\p{L}\p{M}\p{N}]/u.test(config.linkTrail))
  ) {
    invalid("linkTrail");
  }
  // 只固定参与解析的配置，避免宿主附带的数据进入解析器缓存身份。
  const cloned = structuredClone<ParserConfig>({
    ext: config.ext,
    html: config.html,
    namespaces: config.namespaces,
    nsid: config.nsid,
    functionHook: config.functionHook,
    variable: config.variable,
    parserFunction: config.parserFunction,
    doubleUnderscore: config.doubleUnderscore,
    protocol: config.protocol,
    img: config.img,
    redirection: config.redirection,
    variants: config.variants,
    excludes: config.excludes ?? [],
    capitalLinks: config.capitalLinks,
    contentLanguage: config.contentLanguage,
    subpageNamespaces: config.subpageNamespaces,
    linkTrail: config.linkTrail,
  });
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
