import defaultConfig from "./mediawiki.json";
import type { ParserConfig } from "./types";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/**
 * 取自 wikiparser-node@2.2.2/config/default.json，上游未标明对应的 MediaWiki 版本。
 * 默认配置已深度冻结。需要调整配置时，使用 `createMediaWikiConfig` 生成副本。
 */
export const MEDIAWIKI_CONFIG: ParserConfig = deepFreeze(defaultConfig as unknown as ParserConfig);
