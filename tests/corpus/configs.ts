import enwiki from "wikiparser-node/config/enwiki.json";
import jawiki from "wikiparser-node/config/jawiki.json";
import llwiki from "wikiparser-node/config/llwiki.json";
import moegirl from "wikiparser-node/config/moegirl.json";
import { MEDIAWIKI_CONFIG, type ParserConfig } from "@/configs";
import { MINIMUM_CONFIG, ZH_CONFIG } from "../helpers/configs";

/** `default` 是库的默认配置快照，其余来自上游解析器。 */
export const CORPUS_CONFIGS: Record<string, ParserConfig> = {
  default: MEDIAWIKI_CONFIG,
  enwiki: enwiki as unknown as ParserConfig,
  jawiki: jawiki as unknown as ParserConfig,
  llwiki: llwiki as unknown as ParserConfig,
  minimum: MINIMUM_CONFIG,
  moegirl: moegirl as unknown as ParserConfig,
  zhwiki: ZH_CONFIG,
};

export interface CorpusPage {
  readonly title: string;
  readonly chars: number;
  readonly bucket: string;
  readonly text: string;
}
