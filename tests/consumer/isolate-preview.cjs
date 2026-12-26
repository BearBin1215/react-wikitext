const assert = require("node:assert/strict");
const { includesParser } = require("./parser-isolation.cjs");

const previewApi = require("react-wikitext/preview");
assert.equal(typeof previewApi.useWikitextPreview, "function");
assert.equal(typeof previewApi.createWikitextWorkerExecutor, "function");
assert.equal(previewApi.prepareWikitext, undefined);
assert.equal(previewApi.createWikitextCompiler, undefined);

assert.equal(includesParser(), false, "preview must not load the default parser");
console.log("preview isolation passed.");
