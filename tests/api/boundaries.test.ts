import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import config from "../../tsconfig.json";
import { moduleReferences } from "../helpers/imports";
import { readSourceEntries } from "../helpers/sources";

const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, process.cwd());

/** 按实际模块路径检查依赖，别名和目录导入与相对导入使用相同规则。 */
function target(file: string, specifier: string): string {
  const { resolvedModule } = ts.resolveModuleName(specifier, resolve(file), options, ts.sys);
  if (!resolvedModule) throw new Error(`无法解析 ${file} → ${specifier}`);
  return resolvedModule.isExternalLibraryImport
    ? specifier
    : relative(process.cwd(), resolvedModule.resolvedFileName).replaceAll("\\", "/");
}

const modules = new Map(
  readSourceEntries("src").map(({ file, code }) => {
    const imports = moduleReferences(file, code).map(({ specifier, kind }) => ({
      file: target(file, specifier),
      kind,
    }));
    return [file.replaceAll("\\", "/"), { code, imports }] as const;
  }),
);

/** 多个起点共用一次遍历。为每个依赖保留最短路径，以便定位间接加载。 */
function runtimePaths(...roots: string[]): Map<string, string> {
  const paths = new Map<string, string>();
  for (const root of roots) {
    const files = [...modules.keys()].filter((file) => file.startsWith(`src/${root}`));
    expect(files, root).not.toHaveLength(0);
    for (const file of files) paths.set(file, file);
  }
  for (const [file, path] of paths) {
    for (const dep of modules.get(file)?.imports ?? []) {
      if (dep.kind === "value" && !paths.has(dep.file)) {
        paths.set(dep.file, `${path} → ${dep.file}`);
      }
    }
  }
  return paths;
}

describe("module reference parsing", () => {
  it("distinguishes type-only imports from value imports", () => {
    const references = moduleReferences(
      "sample.ts",
      [
        'import type { A } from "./a";',
        'import { type B, C } from "./b";',
        'import { type F } from "./f";',
        'export type { D } from "./d";',
        'export { E } from "./e";',
        'export { type G } from "./g";',
        'import "./side-effect";',
        'const lazy = import("./lazy");',
        "const cjs = require(`./cjs`);",
        'import type Legacy = require("./legacy");',
        'const typed: import("./typed").T = {} as never;',
      ].join("\n"),
    );
    expect(references).toEqual([
      { specifier: "./a", kind: "type" },
      { specifier: "./b", kind: "value" },
      { specifier: "./f", kind: "value" },
      { specifier: "./d", kind: "type" },
      { specifier: "./e", kind: "value" },
      { specifier: "./g", kind: "value" },
      { specifier: "./side-effect", kind: "value" },
      { specifier: "./lazy", kind: "value" },
      { specifier: "./cjs", kind: "value" },
      { specifier: "./legacy", kind: "type" },
      { specifier: "./typed", kind: "type" },
    ]);
  });
});

describe("package layer boundaries", () => {
  it("enforces layer direction even for type-only references", () => {
    const ui =
      /^(?:src\/(?:(?:react|devtools)\/|entries\/(?:index|view|preview|devtools)\.ts$)|react(?:-dom)?(?:\/|$))/u;
    for (const [file, { imports }] of modules) {
      const layer = /^src\/(core|lexical|site|syntax|ast|snapshots)\//u.exec(file)?.[1];
      for (const dep of imports) {
        if (!file.startsWith("src/entries/")) {
          expect(dep.file, file).not.toMatch(/^src\/entries\//u);
        }
        if (!ui.test(file)) expect(dep.file, file).not.toMatch(ui);
        if (layer && dep.file.startsWith("src/")) {
          const allowed =
            layer === "snapshots" ? [layer, "core", "ast", "syntax"] : [layer, "core"];
          expect(allowed, `${file} → ${dep.file}`).toContain(dep.file.split("/")[1]);
        }
      }
    }
  });

  it("keeps errors runtime-independent", () => {
    const errors = modules.get("src/core/errors.ts");
    expect(errors?.imports.filter((dep) => dep.kind === "value")).toEqual([]);
  });

  it("keeps queries independent of validation and snapshot construction", () => {
    for (const [file, path] of runtimePaths("query/", "entries/query.ts")) {
      expect(file, path).toMatch(/^src\/(?:(?:core|ast|query)\/|entries\/query\.ts$)/u);
      expect(file, path).not.toMatch(/\/validate[^/]*\.ts$/u);
    }
  });

  it("uses only library modules and HTML entity utilities for parsing and expansion", () => {
    const paths = runtimePaths(
      "core/",
      "site/",
      "lexical/",
      "syntax/",
      "ast/",
      "parser/",
      "expand/",
      "entries/parse.ts",
      "entries/ast.ts",
      "entries/configs.ts",
      "entries/expand.ts",
    );
    for (const [file, path] of paths) {
      expect(file, path).toMatch(/^(?:src\/|package\.json$|entities$)/u);
      expect(modules.get(file)?.code ?? "", path).not.toMatch(
        /\bwindow\.|\bglobalThis\.(?:document|Parser)\b/u,
      );
    }
  });

  const parser = /^src\/parser\//u;
  const defaultParser = /^src\/parser\/(?:scanner\/|default\.ts$)/u;
  const defaultSite = /^src\/site\/(?:config|mediawiki)\./u;
  const prepare = /^src\/(?:hast|unified)\//u;
  const expand = /^src\/expand\//u;
  const extras = /^src\/(?:devtools|worker|react\/preview)\//u;
  const checks: [string[], RegExp[]][] = [
    [
      ["ast/", "entries/ast.ts"],
      [defaultParser, defaultSite, expand, prepare],
    ],
    [["entries/configs.ts"], [parser, expand, prepare]],
    [
      ["parser/", "entries/parse.ts"],
      [expand, prepare],
    ],
    [
      ["expand/", "entries/expand.ts"],
      [parser, defaultSite, prepare],
    ],
    [
      [
        "hast/",
        "unified/",
        "worker/",
        "entries/hast.ts",
        "entries/unified.ts",
        "entries/worker.ts",
      ],
      [parser, defaultSite, expand],
    ],
    [
      ["react/view/", "entries/view.ts"],
      [parser, defaultSite, expand, prepare, extras, /^(?:entities|hast-util-sanitize)$/u],
    ],
    [
      ["react/preview/", "entries/preview.ts"],
      [parser, defaultSite, expand, /^src\/(?:worker\/handler\.ts$|devtools\/|react\/view\/)/u],
    ],
    [
      ["devtools/", "entries/devtools.ts"],
      [parser, defaultSite, expand, prepare, /^(?:src\/react\/|react-dom(?:\/|$))/u],
    ],
    [["entries/index.ts"], [expand, extras]],
  ];
  it.each(checks)("isolates runtime dependencies of %j", (roots, blocked) => {
    const violations = [...runtimePaths(...roots)]
      .filter(([file]) => blocked.some((rule) => rule.test(file)))
      .map(([, path]) => path);
    expect(violations).toEqual([]);
  });
});
