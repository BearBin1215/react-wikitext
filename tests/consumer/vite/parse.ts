import { flattenNodes } from "react-wikitext/query";
import { prepareWikitext } from "react-wikitext/hast";
import { parseWikitext } from "react-wikitext/parse";
import { SOURCE } from "./fixture";
import { summarize } from "./hast";

const document = parseWikitext(SOURCE);
const prepared = prepareWikitext(document);
const summary = summarize(prepared.hast);
const ranges = parseWikitext("{{T|}}<includeonly>i</includeonly>", { retainSyntax: true }).syntax!;

(globalThis as { consumerResult?: unknown }).consumerResult = {
  parser: document.meta.parser,
  parserVersion: document.meta.parserVersion,
  sourceLength: document.source.length,
  nodes: flattenNodes(document.ast).length,
  ranges: {
    emptyParameter: ranges.children[0]!.children[1]!.range,
    includeContent: ranges.children[1]!.children[1]!.range,
  },
  ...summary,
};
