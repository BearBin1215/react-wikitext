const assert = require("node:assert/strict");
const { includesParser, includesReact } = require("./parser-isolation.cjs");

const workerApi = require("react-wikitext/worker");
assert.equal(typeof workerApi.createWikitextWorkerHandler, "function");
assert.equal(typeof workerApi.attachWikitextWorker, "function");
assert.equal(workerApi.useWikitextPreview, undefined);

assert.equal(includesParser(), false, "worker must not load the default parser");
assert.equal(includesReact(), false, "worker must not load React");
console.log("worker isolation passed.");
