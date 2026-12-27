const assert = require("node:assert/strict");
const { includesParser, includesReact } = require("./parser-isolation.cjs");

const expandApi = require("react-wikitext/expand");
assert.equal(expandApi.expandWikitext, undefined);
assert.equal(typeof expandApi.createWikitextCompiler, "function");
assert.equal(typeof expandApi.createTemplateTableProvider, "function");
assert.equal(typeof expandApi.WikitextExpandError, "function");
assert.equal(typeof expandApi.WikitextError, "function");
assert.equal(expandApi.prepareWikitext, undefined);

assert.equal(includesParser(), false, "expand must not load the default parser");
assert.equal(includesReact(), false, "expand must not load React");
console.log("expand isolation passed.");
