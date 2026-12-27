import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteAliases } from "./build/entries.ts";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));
const playgroundSrc = resolve(repoRoot, "playground/src");

export default defineConfig(({ mode }) => ({
  root: "playground",
  server: {
    host: "127.0.0.1",
    fs: {
      allow: [repoRoot],
    },
  },
  plugins: [react()],
  resolve: {
    alias: [
      ...viteAliases(repoRoot, mode === "dist"),
      { find: /^@pg\//u, replacement: `${playgroundSrc}/` },
    ],
  },
}));
