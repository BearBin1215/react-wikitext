import { flattenNodes } from "react-wikitext/query";
import { prepareWikitext } from "react-wikitext/hast";
import { parseWikitext } from "react-wikitext/parse";
import { SOURCE } from "./source.mjs";
import { summarize } from "./hast.mjs";

const document = parseWikitext(SOURCE);
const prepared = prepareWikitext(document);
const ranges = parseWikitext("{{T|}}<includeonly>i</includeonly>", { retainSyntax: true }).syntax;

globalThis.consumerResult = {
  parser: document.meta.parser,
  parserVersion: document.meta.parserVersion,
  sourceLength: document.source.length,
  nodes: flattenNodes(document.ast).length,
  ranges: {
    emptyParameter: ranges.children[0].children[1].range,
    includeContent: ranges.children[1].children[1].range,
  },
  ...summarize(prepared.hast),
};
