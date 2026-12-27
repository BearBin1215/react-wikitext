const assert = require("node:assert/strict");
const { includesParser, includesReact } = require("./parser-isolation.cjs");

const ast = require("react-wikitext/ast");
assert.equal(typeof ast.flattenNodes, "function");
assert.equal(typeof ast.WikitextError, "function");
assert.equal(ast.WikitextExpandError, undefined);
assert.equal(ast.WikitextPrepareError, undefined);
assert.equal(includesParser(), false, "ast must not load the default parser");
assert.equal(includesReact(), false, "ast must not load React");
console.log("ast isolation passed.");
