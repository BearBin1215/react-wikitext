const assert = require("node:assert/strict");
const { includesParser, includesReact } = require("./parser-isolation.cjs");

const hast = require("react-wikitext/hast");
assert.equal(typeof hast.prepareWikitext, "function");
assert.equal(hast.collectHeadings, undefined);
assert.equal(hast.resolvePrepareSettings, undefined);
assert.equal(hast.resolveWikitextLabels, undefined);
assert.equal(typeof hast.WikitextError, "function");
assert.equal(includesParser(), false, "hast must not load the default parser");
assert.equal(includesReact(), false, "hast must not load React");
console.log("hast isolation passed.");
