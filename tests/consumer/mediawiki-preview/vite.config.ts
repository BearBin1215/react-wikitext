import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [react()],
  build: {
    outDir: resolve(root, "dist"),
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: resolve(root, "src/gadget.tsx"),
      formats: ["iife"],
      name: "WikitextLivePreview",
      fileName: () => "gadget.js",
      cssFileName: "gadget",
    },
  },
});
