import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

/** 语料由维护者提供，不入库也不进 CI，因此与 `pnpm test` 的默认配置分开。 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/corpus/**/*.measure.ts"],
    testTimeout: 1_800_000,
  },
});
