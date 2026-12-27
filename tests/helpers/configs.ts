import { createMediaWikiConfig, type ParserConfig } from "react-wikitext/configs";
import { CONFIG_PRESETS } from "../fixtures/parser-configs";

export const MINIMUM_CONFIG = {
  ...createMediaWikiConfig(),
  ...structuredClone(CONFIG_PRESETS.minimum),
};
export const ZH_CONFIG = { ...createMediaWikiConfig(), ...structuredClone(CONFIG_PRESETS.zhwiki) };

export function configWithHtmlTags(tags: readonly string[]): ParserConfig {
  const config = structuredClone(MINIMUM_CONFIG);
  config.html[0].push(...tags);
  return config;
}
