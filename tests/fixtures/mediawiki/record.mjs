import { mkdirSync, writeFileSync } from "node:fs";
import suite from "./cases.json" with { type: "json" };
import historical from "./html-containers.json" with { type: "json" };
import { record } from "./recording.ts";

const apiUrl = process.argv[2];
if (!apiUrl) throw new Error("Usage: pnpm oracle:mediawiki <api.php URL>");

// 所有响应均通过校验后才落盘。历史组仅用于检查文件名冲突。
const files = await record(apiUrl, suite, historical.cases);
const expectedDir = new URL("expected/", import.meta.url);
mkdirSync(expectedDir, { recursive: true });
for (const [file, content] of files) {
  writeFileSync(new URL(file, expectedDir), content);
}
console.log(
  `Recorded ${Object.keys(suite.cases).length} cases from ${suite.generator} (${suite.lang}).`,
);
