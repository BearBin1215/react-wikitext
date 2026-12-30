import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { bundleAsync, Features } from "lightningcss";
import { defineConfig } from "tsdown";
import { declarations } from "./build/declarations.ts";
import { entries } from "./build/entries.ts";

const cssArtifacts = entries.filter((entry) => entry.kind === "style");
const scripts = entries.filter((entry) => entry.kind === "script");

let assetsQueue = Promise.resolve();

// 双格式构建会并发触发本钩子；串行构建并原子替换，避免交错写入。
function buildAssets(): Promise<void> {
  const run = assetsQueue
    .then(() =>
      Promise.all(
        cssArtifacts.map(async ({ source, dist }) => {
          const bundled = await bundleAsync({
            filename: source,
            include: Features.Nesting,
          });
          const temporary = `${dist}.tmp`;
          await writeFile(temporary, bundled.code);
          await rename(temporary, dist);
        }),
      ),
    )
    .then(async () => {
      const [license, dependencies] = await Promise.all([
        readFile("LICENSE", "utf8"),
        readFile("build/third-party-licenses.txt", "utf8"),
      ]);
      return writeFile("dist/LICENSE", `${license}\n${dependencies}`);
    });
  assetsQueue = run.catch(() => {});
  return run;
}

export default defineConfig({
  // style-to-js 只有 CJS main；browser 条件使 ESM/CJS 都能解析它。
  platform: "browser",
  target: "es2022",
  entry: Object.fromEntries(scripts.map(({ name, source }) => [name, source])),
  format: ["esm", "cjs"],
  inputOptions: {
    // 覆盖 CJS 默认的 Node 条件，避免 vfile 向浏览器产物引入 node:* 模块。
    platform: "browser",
  },
  dts: false,
  // 标记浏览器侧 React 入口，供 React Server Components 识别客户端边界。
  banner: ({ fileName }) =>
    /^(?:index|view|preview|worker|devtools)\.(?:js|cjs)$/u.test(fileName)
      ? '"use client";'
      : undefined,
  sourcemap: true,
  exports: {
    customExports(pkg) {
      for (const { name, dist } of scripts) {
        pkg[name === "index" ? "." : `./${name}`] = {
          import: { types: `./dist/${name}.d.ts`, default: dist },
          require: { types: `./dist/${name}.d.cts`, default: `./dist/${name}.cjs` },
        };
      }
      for (const { name, dist } of cssArtifacts) pkg[`./${name}`] = dist;
      for (const { name, dist } of entries.filter((entry) => entry.kind === "types")) {
        pkg[`./${name}`] = { types: dist };
      }
      return pkg;
    },
  },
  deps: {
    neverBundle: ["react", "react-dom", /^react\//],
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
      name: "wikitext-assets",
      async buildStart() {
        this.addWatchFile(resolve("LICENSE"));
        this.addWatchFile(resolve("build/third-party-licenses.txt"));
        for (const file of await readdir("src/styles")) {
          if (file.endsWith(".css")) this.addWatchFile(resolve("src/styles", file));
        }
      },
    },
  ],
  hooks: {
    "build:before": ({ options, buildOptions }) => {
      if (options.format === "es") buildOptions.plugins = [buildOptions.plugins, declarations()];
    },
    "build:done": buildAssets,
  },
});
