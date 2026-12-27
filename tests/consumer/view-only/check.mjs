import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBuild } from "../check-build.mjs";
import { includesParser } from "../parser-isolation.cjs";
import { traceEntry } from "../trace-entry.mjs";

const trace = traceEntry(fileURLToPath(import.meta.resolve("react-wikitext/view")));
if (includesParser(trace.files)) throw new Error("The view entry includes the default parser.");
const forbiddenLibraryCode = /createHastSanitizeSchema|hast-util-sanitize|from\s+["']entities["']/u;
for (const file of trace.files) {
  if (forbiddenLibraryCode.test(readFileSync(file, "utf8"))) {
    throw new Error(`view entry reached sanitizer code: ${file}`);
  }
}
for (const specifier of trace.external) {
  if (/^(?:entities|hast-util-sanitize)(?:\/|$)/u.test(specifier)) {
    throw new Error(`view entry kept a forbidden external import: ${specifier}`);
  }
}

checkBuild(new URL("./dist/", import.meta.url), "vite", ["index.html"]);
console.log({
  entryFiles: trace.files.map((file) => basename(file)),
  externalImports: trace.external,
});
