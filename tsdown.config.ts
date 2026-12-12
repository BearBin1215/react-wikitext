import { readdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { bundleAsync, Features } from "lightningcss";
import { defineConfig } from "tsdown";

const cssArtifacts = [
  { from: "src/styles/tokens.css", to: "dist/tokens.css" },
  { from: "src/styles/view.css", to: "dist/styles.css" },
  { from: "src/styles/components.css", to: "dist/components.css" },
  { from: "src/styles/devtools.css", to: "dist/devtools.css" },
] as const;

let cssQueue = Promise.resolve();

// 双格式构建会并发触发本钩子；串行构建并原子替换，避免交错写入。
function buildCss(): Promise<void> {
  const run = cssQueue
    .then(() =>
      Promise.all(
        cssArtifacts.map(async ({ from, to }) => {
          const bundled = await bundleAsync({
            filename: from,
            include: Features.Nesting,
          });
          const temporary = `${to}.tmp`;
          await writeFile(temporary, bundled.code);
          await rename(temporary, to);
        }),
      ),
    )
    .then(() => undefined);
  cssQueue = run.catch(() => {});
  return run;
}

const subpaths = [
  "index",
  "ast",
  "parse",
  "expand",
  "hast",
  "unified",
  "view",
  "preview",
  "worker",
  "configs",
  "devtools",
] as const;

function subpathExports() {
  return Object.fromEntries(
    subpaths.map((name) => {
      const base = name === "index" ? "." : `./${name}`;
      return [
        base,
        {
          import: {
            types: `./dist/${name}.d.ts`,
            default: `./dist/${name}.js`,
          },
          require: {
            types: `./dist/${name}.d.cts`,
            default: `./dist/${name}.cjs`,
          },
        },
      ];
    }),
  );
}

export default defineConfig({
  // 依赖包含仅有 main 字段的 CJS 工具（style-to-js）；browser 解析同时服务 ESM/CJS 产物。
  platform: "browser",
  target: "es2022",
  entry: {
    index: "src/index.ts",
    ast: "src/ast/index.ts",
    parse: "src/parse/index.ts",
    expand: "src/expand/index.ts",
    hast: "src/hast/index.ts",
    unified: "src/unified/index.ts",
    view: "src/view/index.ts",
    preview: "src/preview/index.ts",
    worker: "src/worker/index.ts",
    configs: "src/configs/index.ts",
    devtools: "src/devtools/index.ts",
  },
  format: ["esm", "cjs"],
  // 统一按浏览器条件解析，避免 CJS 产物取到 vfile 的 `#minproc`/`#minpath`/`#minurl` Node 分支，
  // 从而在 `dist/*.cjs` 中产生 `require("node:process")` 这类浏览器无法解析的依赖。
  inputOptions: {
    // tsdown 默认把 CJS 格式按 node 平台解析，会让 vfile 取到 `#minproc`/`#minpath`/`#minurl`
    // 的 Node 分支，于是 `dist/*.cjs` 出现 `require("node:process")`。这里显式覆盖为 browser。
    platform: "browser",
  },
  dts: {
    tsconfig: "./tsconfig.build.json",
  },
  // 浏览器入口（根、/view、/preview、/worker、/devtools）统一声明 client 边界；
  // 其中根、/view、/preview 与 /devtools 还会调用 React hooks。
  banner: ({ fileName }) =>
    /^(?:index|view|preview|worker|devtools)\.(?:js|cjs)$/u.test(fileName)
      ? '"use client";'
      : undefined,
  sourcemap: true,
  exports: {
    customExports(pkg) {
      Object.assign(pkg, subpathExports());
      pkg["./styles.css"] = "./dist/styles.css";
      pkg["./components.css"] = "./dist/components.css";
      pkg["./tokens.css"] = "./dist/tokens.css";
      pkg["./devtools.css"] = "./dist/devtools.css";
      pkg["./package.json"] = "./package.json";
      return pkg;
    },
  },
  deps: {
    neverBundle: ["react", "react-dom", /^react\//, /^wikiparser-node(\/|$)/],
    // 运行时工具依赖会内联进产物；其中 unified/hast 工具是 ESM-only，CJS 产物需要连同传递依赖一起打包。
    alwaysBundle: [
      "entities",
      "inline-style-parser",
      "unified",
      "vfile",
      "hast-util-sanitize",
      "hast-util-to-jsx-runtime",
    ],
  },
  plugins: [
    {
      name: "wikitext-css",
      async buildStart() {
        for (const file of await readdir("src/styles")) {
          if (file.endsWith(".css")) this.addWatchFile(resolve("src/styles", file));
        }
      },
    },
  ],
  hooks: {
    "build:done": buildCss,
  },
});
