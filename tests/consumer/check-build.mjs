import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";

const pages = ["index.html", "components.html", "layers.html", "parse.html", "worker.html"];

export function checkBuild(dist, bundler, expectedPages = pages) {
  for (const page of expectedPages) {
    assert(statSync(new URL(page, dist)).isFile(), `${bundler} did not emit ${page}`);
  }
  const assets = bundler === "vite" ? new URL("assets/", dist) : dist;
  const files = readdirSync(assets);
  const jsAssets = files.filter((file) => file.endsWith(".js"));
  const cssAssets = files.filter((file) => file.endsWith(".css"));
  assert(jsAssets.length, `${bundler} produced no JS assets`);
  assert(
    cssAssets.some((file) =>
      readFileSync(new URL(file, assets), "utf8").includes("wikitext-theme"),
    ),
    `${bundler} did not bundle the stylesheet entry`,
  );

  let jsBytes = 0;
  let gzipBytes = 0;
  for (const file of jsAssets) {
    const content = readFileSync(new URL(file, assets));
    assert.doesNotMatch(
      content.toString("utf8"),
      /from\s+["']react["']|require\(["']react["']\)/u,
      `${bundler} left React unbundled in ${file}`,
    );
    jsBytes += content.length;
    gzipBytes += gzipSync(content).length;
  }
  const report = { bundler, pages: expectedPages, jsAssets, cssAssets, jsBytes, gzipBytes };
  console.log(JSON.stringify(report, null, 2));
  return report;
}
