const assert = require("node:assert/strict");
const { includesParser, includesReact } = require("./parser-isolation.cjs");

const parseApi = require("react-wikitext/parse");
assert.equal(typeof parseApi.parseWikitext, "function");
assert.equal(parseApi.createWikiparserAdapter, undefined);
assert.equal(parseApi.normalizeSource, undefined);
assert.equal(includesParser(), true, "parse must load the default parser");
assert.equal(includesReact(), false, "parse must not load React");
console.log("parse isolation passed.");
