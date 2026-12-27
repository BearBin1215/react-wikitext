const assert = require("node:assert/strict");
const { includesParser, includesReact } = require("./parser-isolation.cjs");

const devtools = require("react-wikitext/devtools");
assert.equal(typeof devtools.AstTree, "function");
assert.equal(typeof devtools.NodeInspector, "function");
assert.equal(typeof devtools.snapshotSelection, "function");
assert.equal(typeof devtools.restoreSelectedId, "function");
assert.equal(typeof devtools.getNodeRange, "function");
assert.equal(devtools.WikitextView, undefined);
assert.equal(devtools.prepareWikitext, undefined);

assert.equal(includesParser(), false, "devtools must not load the default parser");
assert.equal(includesReact(), true, "devtools must load React");
console.log("devtools isolation passed.");
