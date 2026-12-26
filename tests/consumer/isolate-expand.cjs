const assert = require("node:assert/strict");
const { includesParser } = require("./parser-isolation.cjs");

const expandApi = require("react-wikitext/expand");
assert.equal(expandApi.expandWikitext, undefined);
assert.equal(typeof expandApi.createWikitextCompiler, "function");
assert.equal(typeof expandApi.createTemplateTableProvider, "function");
assert.equal(typeof expandApi.WikitextExpandError, "function");
assert.equal(typeof expandApi.WikitextError, "function");
assert.equal(expandApi.prepareWikitext, undefined);

const cache = Object.keys(require.cache).map((file) => file.replace(/\\/gu, "/"));
assert.equal(includesParser(), false, "expand must not load the default parser");
assert.equal(
  cache.some((file) => /\/node_modules\/(?:react|react-dom)\//u.test(file)),
  false,
  "expand must not load React",
);
console.log("expand isolation passed.");
