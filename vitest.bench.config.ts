import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
import { viteAliases } from "./build/entries.ts";

// 显式采样以保留逐次数据和阶段元信息。
export default defineConfig({
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      ...viteAliases(fileURLToPath(new URL(".", import.meta.url))),
    ],
  },
  test: {
    environment: "node",
    pool: "forks",
    execArgv: ["--expose-gc"],
    include: ["tests/performance/report.measure.ts"],
    testTimeout: 600_000,
  },
});
