import { readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";

// 浏览器宿主也可能解析到 require 分支，产物中不能保留 Node 内置模块。
const dist = new URL(".", import.meta.resolve("react-wikitext"));
const files = readdirSync(dist).filter((file) => file.endsWith(".cjs"));

if (files.length === 0) {
  throw new Error("dist/*.cjs is empty; run `pnpm build` first.");
}

const offenders = [];
for (const file of files) {
  const code = readFileSync(new URL(file, dist), "utf8");
  for (const [call, name] of code.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/gu)) {
    if (name.startsWith("node:") || isBuiltin(name)) offenders.push(`${file}: ${call}`);
  }
}

if (offenders.length > 0) {
  console.error(offenders.join("\n"));
  throw new Error("CJS output references Node built-ins; force browser resolution in tsdown.");
}

console.log(`CJS external check passed (${files.length} files).`);
