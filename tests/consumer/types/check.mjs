import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const compiler = require.resolve("typescript/bin/tsc");
const directory = fileURLToPath(new URL(".", import.meta.url));
const checks = [
  ["tsconfig.node16.json"],
  ["tsconfig.nodenext.json"],
  ["tsconfig.bundler.json"],
  ["tsconfig.reverse.json"],
  ["tsconfig.reverse.json", "--module", "NodeNext", "--moduleResolution", "NodeNext"],
];
for (const format of ["esm", "cjs"]) {
  const config = `identity/tsconfig.${format}.json`;
  checks.push([config]);
  checks.push([config, "--module", "NodeNext", "--moduleResolution", "NodeNext"]);
}

for (const [config, ...options] of checks) {
  console.log(`Consumer types: ${config}${options.length ? " (NodeNext)" : ""}`);
  const result = spawnSync(process.execPath, [compiler, "-p", config, ...options], {
    cwd: directory,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
