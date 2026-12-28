import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };

const mode = process.argv[2];
assert(["node", "react", "browser"].includes(mode), "Expected node, react or browser");
const dependencies = { [pkg.name]: "file:./react-wikitext.tgz" };
const commands = [];
const tools = [];
if (mode === "node") {
  commands.push("node node-parse.mjs esm", "node node-parse.mjs cjs");
} else {
  for (const name of ["react", "react-dom", "@types/react", "@types/react-dom"]) {
    dependencies[name] = JSON.parse(
      readFileSync(join("node_modules", name, "package.json"), "utf8"),
    ).version;
  }
  tools.push("typescript", "lightningcss");
  commands.push(pkg.scripts["test:exports"], pkg.scripts["test:types:consumer"]);
}
if (mode === "browser") {
  tools.push("vite", "webpack", "webpack-cli", "@playwright/test", "@axe-core/playwright");
  for (const name of ["size", "vite", "webpack", "view-only", "view-only:webpack", "a11y:build"]) {
    commands.push(pkg.scripts["test:" + name]);
  }
  commands.push(
    "node tests/consumer/browser/generate-budget.mjs",
    "playwright test --config playwright.consumer.config.ts",
  );
}

// 复用锁定的测试工具。库、React 及其类型只由宿主的 npm 安装提供。
const devDependencies = Object.fromEntries(
  tools.map((name) => [name, "file:" + realpathSync(join("node_modules", name))]),
);
const host = mkdtempSync(join(tmpdir(), "react-wikitext-"));
const manifest = join(host, "package.json");
const options = { cwd: host, stdio: "inherit", env: { ...process.env, NODE_PATH: "" } };
try {
  writeFileSync(
    manifest,
    JSON.stringify({
      private: true,
      type: "module",
      dependencies,
      devDependencies,
      scripts: { test: commands.join(" && ") },
    }),
  );
  cpSync("test-results/npm/react-wikitext.tgz", join(host, "react-wikitext.tgz"));
  if (mode === "node") {
    cpSync("tests/consumer/node-parse.mjs", join(host, "node-parse.mjs"));
  } else {
    const skip = new Set([
      "dist",
      "dist-webpack",
      "snapshot.json",
      "node_modules",
      "mediawiki-preview",
    ]);
    cpSync("tests/consumer", join(host, "tests/consumer"), {
      recursive: true,
      filter: (file) => !skip.has(basename(file)),
    });
    cpSync("src/styles", join(host, "src/styles"), { recursive: true });
  }
  if (mode === "browser")
    cpSync("playwright.consumer.config.ts", join(host, "playwright.consumer.config.ts"));

  execSync("npm install --ignore-scripts --no-audit --no-fund --prefer-offline", options);
  const require = createRequire(manifest);
  assert.equal(
    require.resolve(pkg.name + "/package.json"),
    join(host, "node_modules", pkg.name, "package.json"),
  );
  assert.equal(require(pkg.name + "/package.json").version, pkg.version);
  execSync("npm test", options);
} finally {
  const results = join(host, "test-results");
  if (existsSync(results)) cpSync(results, "test-results", { recursive: true });
  rmSync(host, { recursive: true, force: true, maxRetries: 3 });
}
