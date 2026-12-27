import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { entrySources } from "./parser-isolation.cjs";
import { traceEntry } from "./trace-entry.mjs";

function checkSources(files) {
  const sources = entrySources(files);
  assert(sources.length > 0, "Missing source maps for /query");
  for (const source of sources) {
    assert.match(source, /(?:^|\/)src\/(?:(?:core|ast|query)\/|entries\/query\.ts$)/u);
    assert.doesNotMatch(source, /\/validate[^/]*\.ts$/u);
  }
}

const require = createRequire(import.meta.url);
const cjs = require("react-wikitext/query");
const files = Object.keys(require.cache);
checkSources(files);
assert(!files.some((file) => /[/\\]node_modules[/\\]react(?:-dom)?[/\\]/u.test(file)));

const esm = await import("react-wikitext/query");
const trace = traceEntry(fileURLToPath(import.meta.resolve("react-wikitext/query")));
checkSources(trace.files);
assert.deepEqual(trace.external, []);

// /ast 还提供解析器工厂和快照能力，只在检查完查询入口后加载。
assert.deepEqual(Object.keys(esm).toSorted(), Object.keys(cjs).toSorted());
for (const [query, ast] of [
  [esm, await import("react-wikitext/ast")],
  [cjs, require("react-wikitext/ast")],
]) {
  assert.equal(typeof query.flattenNodes, "function");
  for (const [key, fn] of Object.entries(query)) assert.equal(fn, ast[key], key);
}
console.log("query isolation passed.");
