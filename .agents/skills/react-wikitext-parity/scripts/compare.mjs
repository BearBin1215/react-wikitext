import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { JSDOM } from "jsdom";
import { runnerImport } from "vite";
import { viteAliases } from "../../../../build/entries.ts";
import { structure } from "../../../../tests/helpers/mediawikiDom.ts";

const [api, skin = "vector-2022"] = process.argv.slice(2);
if (!api || process.stdin.isTTY) {
  throw new Error("Usage: node compare.mjs <api.php URL> [skin] with a JSON array on stdin");
}
const sources = JSON.parse(readFileSync(0, "utf8"));
if (!Array.isArray(sources) || !sources.length || sources.some((s) => typeof s !== "string")) {
  throw new Error("Expected a non-empty JSON array of wikitext strings on stdin.");
}

async function request(params) {
  const response = await fetch(api, {
    method: "POST",
    body: new URLSearchParams({ ...params, format: "json", formatversion: "2" }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error("MediaWiki HTTP " + response.status);
  const result = await response.json();
  if (result.error) throw new Error(result.error.info);
  return result;
}

function preText(root) {
  return Array.from(root.querySelectorAll("pre"), (node) => node.textContent);
}

const { query } = await request({ action: "query", meta: "siteinfo", siprop: "general" });
const { generator, lang } = query.general;
const {
  module: { renderView, MEDIAWIKI_COMPARE_OPTIONS },
} = await runnerImport("./tests/helpers/parse.ts", {
  resolve: { alias: [{ find: "@", replacement: resolve("src") }, ...viteAliases(process.cwd())] },
});

const results = [];
for (const text of sources) {
  // oxlint-disable-next-line no-await-in-loop -- 逐条请求，避免同时向站点提交整批输入。
  const { parse } = await request({
    action: "parse",
    title: "Demo",
    text,
    contentmodel: "wikitext",
    useskin: skin,
    prop: "text|sections",
    disableeditsection: "1",
    disablelimitreport: "1",
  });
  const react = renderView(text, {}, MEDIAWIKI_COMPARE_OPTIONS);
  const site = JSDOM.fragment(parse.text).querySelector(".mw-parser-output");
  const view = JSDOM.fragment(react).querySelector(".wikitext-view");
  if (!site || !view) throw new Error("Missing MediaWiki or React content wrapper.");
  results.push({
    text,
    sameStructure: isDeepStrictEqual(structure(site), structure(view)),
    samePreText: isDeepStrictEqual(preText(site), preText(view)),
    mediawiki: parse.text,
    react,
    showtoc: parse.showtoc,
    sections: parse.sections,
  });
}
console.log(JSON.stringify({ generator, lang, skin, results }, null, 2));
