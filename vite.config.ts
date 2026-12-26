import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));
const playgroundSrc = resolve(repoRoot, "playground/src");

const librarySource = (path: string) => resolve(repoRoot, "src", path);
const libraryDist = (path: string) => resolve(repoRoot, "dist", path);

const sourceAliases = [
  { find: /^react-wikitext$/u, replacement: librarySource("index.ts") },
  { find: /^react-wikitext\/ast$/u, replacement: librarySource("ast/index.ts") },
  { find: /^react-wikitext\/parse$/u, replacement: librarySource("parse/index.ts") },
  { find: /^react-wikitext\/expand$/u, replacement: librarySource("expand/index.ts") },
  { find: /^react-wikitext\/hast$/u, replacement: librarySource("hast/index.ts") },
  { find: /^react-wikitext\/unified$/u, replacement: librarySource("unified/index.ts") },
  { find: /^react-wikitext\/view$/u, replacement: librarySource("view/index.ts") },
  { find: /^react-wikitext\/preview$/u, replacement: librarySource("preview/index.ts") },
  { find: /^react-wikitext\/worker$/u, replacement: librarySource("worker/index.ts") },
  { find: /^react-wikitext\/configs$/u, replacement: librarySource("configs/index.ts") },
  { find: /^react-wikitext\/devtools$/u, replacement: librarySource("devtools/index.ts") },
  { find: /^react-wikitext\/styles\.css$/u, replacement: librarySource("styles/view.css") },
  {
    find: /^react-wikitext\/components\.css$/u,
    replacement: librarySource("styles/components.css"),
  },
  { find: /^react-wikitext\/tokens\.css$/u, replacement: librarySource("styles/tokens.css") },
  { find: /^react-wikitext\/devtools\.css$/u, replacement: librarySource("styles/devtools.css") },
];

const distAliases = [
  { find: /^react-wikitext$/u, replacement: libraryDist("index.js") },
  { find: /^react-wikitext\/ast$/u, replacement: libraryDist("ast.js") },
  { find: /^react-wikitext\/parse$/u, replacement: libraryDist("parse.js") },
  { find: /^react-wikitext\/expand$/u, replacement: libraryDist("expand.js") },
  { find: /^react-wikitext\/hast$/u, replacement: libraryDist("hast.js") },
  { find: /^react-wikitext\/unified$/u, replacement: libraryDist("unified.js") },
  { find: /^react-wikitext\/view$/u, replacement: libraryDist("view.js") },
  { find: /^react-wikitext\/preview$/u, replacement: libraryDist("preview.js") },
  { find: /^react-wikitext\/worker$/u, replacement: libraryDist("worker.js") },
  { find: /^react-wikitext\/configs$/u, replacement: libraryDist("configs.js") },
  { find: /^react-wikitext\/devtools$/u, replacement: libraryDist("devtools.js") },
  { find: /^react-wikitext\/styles\.css$/u, replacement: libraryDist("styles.css") },
  { find: /^react-wikitext\/components\.css$/u, replacement: libraryDist("components.css") },
  { find: /^react-wikitext\/tokens\.css$/u, replacement: libraryDist("tokens.css") },
  { find: /^react-wikitext\/devtools\.css$/u, replacement: libraryDist("devtools.css") },
];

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
      ...(mode === "dist" ? distAliases : sourceAliases),
      { find: /^@pg\//u, replacement: `${playgroundSrc}/` },
    ],
  },
}));
