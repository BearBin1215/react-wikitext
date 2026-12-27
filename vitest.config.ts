import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { viteAliases } from "./build/entries.ts";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      { find: "@pg", replacement: fileURLToPath(new URL("./playground/src", import.meta.url)) },
      ...viteAliases(fileURLToPath(new URL(".", import.meta.url))),
    ],
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx}"],
    tags: [{ name: "slow", description: "大规模解析与渲染预算测试" }],
    testTimeout: 20_000,
  },
});
