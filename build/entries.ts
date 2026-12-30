import { resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };
import tsconfig from "../tsconfig.json" with { type: "json" };

// 只有 tsconfig 中按包名精确映射的路径才是公共入口，内部别名不参与发布。
export const entries = Object.entries(tsconfig.compilerOptions.paths)
  .filter(([id]) => id === pkg.name || id.startsWith(`${pkg.name}/`))
  .map(([id, paths]) => {
    const [source] = paths;
    if (!source || paths.length !== 1 || id.includes("*") || source.includes("*")) {
      throw new Error(`Expected a single exact source path for ${id}`);
    }
    const name = id === pkg.name ? "index" : id.slice(pkg.name.length + 1);
    const kind = name.endsWith(".css") ? "style" : name === "ast-types" ? "types" : "script";
    const dist =
      kind === "types"
        ? source.replace("./src/", "./dist/types/").replace(/\.ts$/u, ".d.ts")
        : `./dist/${name}${kind === "style" ? "" : ".js"}`;
    return { id, name, source, dist, kind };
  });

export function viteAliases(root: string, useDist = false) {
  return entries.map(({ id, source, dist }) => ({
    find: new RegExp(`^${id.replaceAll(".", "\\.")}$`, "u"),
    replacement: resolve(root, useDist ? dist : source),
  }));
}
