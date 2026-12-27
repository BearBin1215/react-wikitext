const assert = require("node:assert/strict");
const { includesParser, includesReact } = require("./parser-isolation.cjs");

const unifiedApi = require("react-wikitext/unified");
assert.equal(typeof unifiedApi.createWikitextProcessor, "function");
assert.equal(includesParser(), false, "unified must not load the default parser");
assert.equal(includesReact(), false, "unified must not load React");
console.log("unified isolation passed.");
