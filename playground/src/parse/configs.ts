import { createMediaWikiConfig, MEDIAWIKI_CONFIG, type ParserConfig } from "react-wikitext/configs";
import { CONFIG_PRESETS } from "../../../tests/fixtures/parser-configs";

export { CONFIG_PRESETS };

export const PARSER_CONFIG_KEYS = ["mediawiki", "zhwiki", "minimum"] as const;

export type ParserConfigKey = (typeof PARSER_CONFIG_KEYS)[number];

export const PARSER_CONFIGS: Record<ParserConfigKey, ParserConfig> = {
  mediawiki: MEDIAWIKI_CONFIG,
  zhwiki: { ...createMediaWikiConfig(), ...structuredClone(CONFIG_PRESETS.zhwiki) },
  minimum: { ...createMediaWikiConfig(), ...structuredClone(CONFIG_PRESETS.minimum) },
};

export const PARSER_CONFIG_LABELS: Record<ParserConfigKey, string> = {
  mediawiki: "mediawiki（内置默认）",
  zhwiki: "zhwiki（中文示例）",
  minimum: "minimum（精简示例）",
};
