import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { includesParser } from "./parser-isolation.cjs";
import { traceEntry } from "./trace-entry.mjs";

import * as rootModule from "react-wikitext";
import { WikitextView } from "react-wikitext";
import * as ast from "react-wikitext/ast";
import * as configs from "react-wikitext/configs";
import * as devtools from "react-wikitext/devtools";
import * as expand from "react-wikitext/expand";
import * as hast from "react-wikitext/hast";
import * as parseApi from "react-wikitext/parse";
import pkg from "react-wikitext/package.json" with { type: "json" };

assert.equal(typeof WikitextView, "function");
assert.equal(typeof rootModule.Wikitext, "function");
assert.equal("expandWikitext" in rootModule, false);
assert.equal("RenderErrorBoundary" in rootModule, false);
assert.equal("createHastIndex" in rootModule, false);
assert.equal("createSemanticIndex" in rootModule, false);
assert.equal("WikitextViewContext" in rootModule, false);

assert.equal(typeof parseApi.parseWikitext, "function");
assert.equal("normalizeSource" in parseApi, false);
assert.equal(typeof hast.prepareWikitext, "function");
assert.equal("collectHeadings" in hast, false);
assert.equal("resolvePrepareSettings" in hast, false);
assert.equal("resolveWikitextLabels" in hast, false);
assert.equal("WikitextError" in hast, true);
assert.equal(typeof hast.sanitizeHref, "function");
assert.equal("normalizeConfig" in configs, false);
assert.equal(typeof ast.flattenNodes, "function");
assert.equal(typeof ast.WikitextError, "function");
assert.equal("WikitextExpandError" in ast, false);
assert.equal("WikitextPrepareError" in ast, false);
assert.equal("createSourceGraphBuilder" in ast, false);
assert.equal("bindSegmentSources" in ast, false);
assert.equal("normalizeWithSegments" in ast, false);
assert.equal("effectiveSourceId" in ast, false);
assert.equal("expandedSourceId" in ast, false);
assert.equal("inputSourceId" in ast, false);
assert.equal("normalizedSourceId" in ast, false);
assert.equal("templateSourceId" in ast, false);
assert.equal(typeof ast.hashText, "function");
assert.equal(typeof ast.findSourceByRole, "function");
assert.equal("WikitextError" in expand, true);
assert.equal(typeof devtools.AstTree, "function");
assert.equal(typeof devtools.NodeInspector, "function");
assert.equal(typeof devtools.getNodeRange, "function");
assert.equal(typeof devtools.getNodeSource, "function");
assert.equal(typeof devtools.snapshotSelection, "function");
assert.equal("WikitextView" in devtools, false);
assert.equal("AstTree" in rootModule, false);

assert.equal("expandWikitext" in expand, false);
assert.equal(typeof expand.createWikitextCompiler, "function");
assert.equal(typeof expand.createTemplateTableProvider, "function");
const require = createRequire(import.meta.url);
await Promise.all(
  [parseApi, require("react-wikitext/parse")].map(async (parserApi) => {
    const compiler = expand.createWikitextCompiler({
      parser: parserApi.createWikiparser({
        config: configs.createMediaWikiConfig({ nsid: { 帮助: 12 } }),
      }),
      provider: expand.createTemplateTableProvider({
        key: "consumer",
        revision: "v1",
        templates: { "Template:T": "hello" },
      }),
    });
    const compilation = await compiler.compile({
      key: "page",
      revision: "1",
      text: "{{T}} {{#expr:2e3}} {{#titleparts:帮助:hello_world/x|1}}",
    });
    assert.equal(compilation.snapshot.source, "hello 2000 Help:Hello world");
    assert.equal(compilation.status, "complete");
    assert.equal(compilation.snapshot.graph.sources.length > 0, true);
    await compiler.dispose();
  }),
);

const document = parseApi.parseWikitext("== Head ==\n[[A|label]]");
assert.equal(document.ast.type, "root");
assert.equal(
  ast.flattenNodes(document.ast).some((node) => node.type === "link"),
  true,
);
const prepared = hast.prepareWikitext(document);
assert.equal(prepared.headings[0]?.id, "Head");
assert.match(renderToStaticMarkup(createElement(WikitextView, { snapshot: prepared })), /<h2\b/u);
assert.equal(hast.sanitizeHref("javascript:alert(1)"), null);

const unified = require("react-wikitext/unified");
assert.equal(typeof unified.createWikitextProcessor, "function");
assert.equal(unified.wikitextParse, undefined);

const manifest = import.meta.resolve("react-wikitext/package.json");
const clientEntries = new Set([".", "./view", "./preview", "./worker", "./devtools"]);
for (const [path, entry] of Object.entries(pkg.exports)) {
  if (typeof entry === "string") continue;
  if (entry.types) {
    assert(existsSync(new URL(entry.types, manifest)), `Missing declaration ${entry.types}`);
    assert.throws(() => require.resolve(pkg.name + path.slice(1)), {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
    });
    continue;
  }
  const specifier = pkg.name + path.slice(1);
  const esm = fileURLToPath(import.meta.resolve(specifier));
  const cjs = require.resolve(specifier);
  for (const [file, { types }] of [
    [esm, entry.import],
    [cjs, entry.require],
  ]) {
    assert(existsSync(new URL(types, manifest)), `Missing declaration ${types}`);
    assert.equal(
      readFileSync(file, "utf8").startsWith('"use client";'),
      clientEntries.has(path),
      file,
    );
  }
  assert.equal(
    includesParser(traceEntry(esm).files),
    path === "." || path === "./parse",
    "Unexpected default parser dependency for " + specifier,
  );
}
const indexSource = readFileSync(new URL(import.meta.resolve("react-wikitext")), "utf8");
assert.equal(indexSource.includes('from "entities"'), false, "entities must be bundled");
assert.match(indexSource, /from "react"/u, "root chunk should keep React external");

console.log("ESM consumer smoke passed.");
