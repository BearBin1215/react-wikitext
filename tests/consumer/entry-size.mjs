import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build, normalizePath } from "vite";

// 每个场景独立构建，避免共享分块把无关入口的成本计入首屏。
const scenes = [
  ["react-wikitext", "Wikitext", 102],
  ["react-wikitext/parse", "parseWikitext", 60],
  ["react-wikitext/expand", "createWikitextCompiler, createTemplateTableProvider", 33],
  ["react-wikitext/hast", "prepareWikitext", 49],
  ["react-wikitext/view", "WikitextView", 14],
  ["react-wikitext/ast", "flattenNodes", 1],
  ["react-wikitext/query", "flattenNodes", 1],
];

const entry = normalizePath(fileURLToPath(new URL("./consumer-entry.js", import.meta.url)));
const dist = normalizePath(fileURLToPath(new URL(".", import.meta.resolve("react-wikitext"))));
const peer = /^react(?:-dom)?(?:\/|$)/u;

async function measure([specifier, names, limitKiB]) {
  const code = `import { ${names} } from "${specifier}"; globalThis.measure = [${names}];`;
  const result = await build({
    configFile: false,
    logLevel: "error",
    plugins: [
      {
        name: "consumer-entry",
        resolveId: (id) => (id === entry ? id : undefined),
        load: (id) => (id === entry ? code : undefined),
      },
    ],
    build: {
      write: false,
      minify: true,
      target: "es2022",
      reportCompressedSize: false,
      rolldownOptions: { input: entry, external: [peer] },
    },
  });
  const chunks = result.output.filter((item) => item.type === "chunk");
  const modules = chunks.flatMap((chunk) => chunk.moduleIds);
  assert(
    modules.some((id) => id.startsWith(dist)),
    `${specifier} must use dist`,
  );
  let bytes = 0;
  let gzipBytes = 0;
  for (const chunk of chunks) {
    bytes += Buffer.byteLength(chunk.code);
    gzipBytes += gzipSync(chunk.code).length;
  }
  return { specifier, names, bytes, gzipBytes, limitKiB };
}

const results = await Promise.all(scenes.map(measure));
console.table(results);
for (const { specifier, gzipBytes, limitKiB } of results) {
  assert(gzipBytes <= limitKiB * 1024, `${specifier} exceeds ${limitKiB} KiB gzip`);
}
