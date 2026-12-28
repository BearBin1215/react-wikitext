import assert from "node:assert/strict";
import { createRequire } from "node:module";

// 两种加载方式分别在全新进程中验证，避免共享模块缓存。
const format = process.argv[2];
assert(format === "esm" || format === "cjs");
const load = format === "cjs" ? createRequire(import.meta.url) : (name) => import(name);
const { flattenNodes } = await load("react-wikitext/query");
const { MEDIAWIKI_CONFIG } = await load("react-wikitext/configs");
const { createTemplateTableProvider, createWikitextCompiler } = await load("react-wikitext/expand");
const { createWikiparser, parseWikitext } = await load("react-wikitext/parse");

const document = parseWikitext("== Head ==\ntext");
assert.equal(document.ast.type, "root");
assert.ok(flattenNodes(document.ast).some((node) => node.type === "heading"));
assert.ok(MEDIAWIKI_CONFIG.ext.includes("ref"));
const compiler = createWikitextCompiler({
  parser: createWikiparser(),
  provider: createTemplateTableProvider({
    key: "consumer:node",
    revision: "v1",
    templates: { "Template:T": "expanded" },
  }),
});
const compilation = await compiler.compile({ key: "page", revision: "1", text: "{{T}}" });
assert.equal(compilation.snapshot.source, "expanded");
assert.equal(compilation.status, "complete");
await compiler.dispose();
console.log(`Node ${process.versions.node} ${format} parse and expand passed.`);
