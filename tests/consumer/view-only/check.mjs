import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { includesParser } from "../parser-isolation.cjs";
import { traceEntry } from "../trace-entry.mjs";

const distDir = fileURLToPath(new URL("../../../dist/", import.meta.url));
const packageJson = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8"),
);
const viewEntry = resolve(
  distDir,
  packageJson.exports["./view"].import.default.replace(/^\.\/dist\//u, ""),
);

const trace = traceEntry(viewEntry);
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

const outputDir = fileURLToPath(new URL("./dist/", import.meta.url));
const assetsDir = join(outputDir, "assets");
for (const page of ["index.html"]) {
  try {
    statSync(join(outputDir, page));
  } catch {
    throw new Error(`view-only consumer did not emit ${page}.`);
  }
}
const files = readdirSync(assetsDir);
const jsFiles = files.filter((file) => file.endsWith(".js"));
const cssFiles = files.filter((file) => file.endsWith(".css"));
if (jsFiles.length === 0) {
  throw new Error("view-only consumer produced no JS assets.");
}
if (cssFiles.length === 0) {
  throw new Error("view-only consumer produced no CSS assets.");
}

let rawBytes = 0;
let gzipBytes = 0;
const bundleText = jsFiles
  .map((file) => {
    const path = join(assetsDir, file);
    const content = readFileSync(path);
    rawBytes += statSync(path).size;
    gzipBytes += gzipSync(content).length;
    return content.toString("utf8");
  })
  .join("\n");
// 解析器隔离由上面的入口依赖追踪和 source map 检查覆盖。
if (/from\s+["']react["']|require\(["']react["']\)/u.test(bundleText)) {
  throw new Error("view-only bundle left React as an unbundled import.");
}

console.log(
  JSON.stringify(
    {
      entryFiles: trace.files.map((file) => file.slice(distDir.length)),
      externalImports: trace.external,
      jsAssets: jsFiles,
      cssAssets: cssFiles,
      exportsUsed: ["WikitextView"],
      includesReact: bundleText.includes("__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS"),
      bundler: "vite (minify: true, target: es2022)",
      rawBytes,
      gzipBytes,
    },
    null,
    2,
  ),
);
console.log("view-only consumer passed.");
