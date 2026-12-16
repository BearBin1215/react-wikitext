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
  // style-to-js 只有 CJS main；browser 条件使 ESM/CJS 都能解析它。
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
  inputOptions: {
    // 覆盖 CJS 默认的 Node 条件，避免 vfile 向浏览器产物引入 node:* 模块。
    platform: "browser",
  },
  dts: {
    tsconfig: "./tsconfig.build.json",
  },
  // 标记浏览器侧 React 入口，供 React Server Components 识别客户端边界。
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
    // unified/hast 工具仅提供 ESM，需要内联才能支持 CJS 产物。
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
