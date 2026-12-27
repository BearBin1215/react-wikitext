import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { moduleReferences } from "../helpers/imports";
import { readSourceEntries, readSourceFiles } from "../helpers/sources";

function valueReferences(directory: string): Array<{ file: string; specifier: string }> {
  return readSourceEntries(directory).flatMap(({ file, code }) =>
    moduleReferences(file, code)
      .filter((reference) => reference.kind === "value")
      .map((reference) => ({ file, specifier: reference.specifier })),
  );
}

describe("module reference parsing", () => {
  it("distinguishes type-only imports from value imports", () => {
    const references = moduleReferences(
      "sample.ts",
      [
        'import type { A } from "./a";',
        'import { type B, C } from "./b";',
        'export type { D } from "./d";',
        'export { E } from "./e";',
        'import "./side-effect";',
        'const lazy = import("./lazy");',
        'const typed: import("./typed").T = {} as never;',
      ].join("\n"),
    );
    expect(references).toEqual([
      { specifier: "./a", kind: "type" },
      { specifier: "./b", kind: "value" },
      { specifier: "./d", kind: "type" },
      { specifier: "./e", kind: "value" },
      { specifier: "./side-effect", kind: "value" },
      { specifier: "./lazy", kind: "value" },
      { specifier: "./typed", kind: "type" },
    ]);
  });
});

describe("layer boundaries", () => {
  const parserLayers = [
    "src/parse",
    "src/lexical",
    "src/ast",
    "src/normalize",
    "src/configs",
    "src/expand",
  ];

  it("keeps shared lexical rules independent of the parser and the compiler", () => {
    for (const { file, specifier } of valueReferences("src/lexical")) {
      expect(specifier, file).not.toMatch(
        /(?:^|\/)(?:parse|expand|normalize|configs|hast|view|unified)(?:\/|$)/u,
      );
    }
  });

  it("uses only project modules and HTML entity utilities at runtime", () => {
    for (const directory of parserLayers) {
      for (const { file, specifier } of valueReferences(directory)) {
        expect(specifier, file).toMatch(/^(?:\.\.?\/|entities$)/u);
      }
    }
  });

  it("does not use a global parser or DOM globals", () => {
    for (const { file, code } of parserLayers.flatMap(readSourceEntries)) {
      expect(code, file).not.toMatch(/\bwindow\.|\bglobalThis\.(?:document|Parser)\b/u);
    }
  });

  it("does not let view load the parser", () => {
    for (const { file, specifier } of valueReferences("src/view")) {
      expect(specifier, file).not.toMatch(/(?:^|\/)(?:parse|configs)(?:\/|$)/u);
    }
  });

  it("keeps view value imports away from the sanitizer implementation", () => {
    for (const { file, specifier } of valueReferences("src/view")) {
      expect(specifier, `${file}: ${specifier}`).not.toMatch(/(?:^|\/)hast\/sanitize$/u);
      expect(specifier, `${file}: ${specifier}`).not.toBe("entities");
      expect(specifier, `${file}: ${specifier}`).not.toBe("hast-util-sanitize");
    }
  });

  it("keeps HAST value imports away from parser orchestration", () => {
    for (const { file, specifier } of valueReferences("src/hast")) {
      expect(specifier, `${file}: ${specifier}`).not.toMatch(
        /(?:^|\/)ast$|(?:^|\/)normalize(?:\/|$)|(?:^|\/)parse(?:\/|$)|(?:^|\/)configs(?:\/|$)/u,
      );
    }
  });

  it("keeps hast and unified independent from React and the default parser", () => {
    for (const directory of ["src/hast", "src/unified"]) {
      for (const { file, specifier } of valueReferences(directory)) {
        expect(specifier, `${file}: ${specifier}`).not.toBe("react");
        expect(specifier, `${file}: ${specifier}`).not.toMatch(/^react(?:-dom)?\//u);
        expect(specifier, file).not.toMatch(/(?:^|\/)(?:parse|configs)(?:\/|$)/u);
      }
    }
  });

  it("keeps compiler orchestration and devtools out of root value imports", () => {
    const code = readFileSync("src/index.ts", "utf8");
    const values = moduleReferences("src/index.ts", code)
      .filter((reference) => reference.kind === "value")
      .map((reference) => reference.specifier);
    for (const specifier of values) {
      expect(specifier).not.toMatch(/(?:^|\/)(?:expand|devtools)(?:\/|$)/u);
    }
    // 错误类只能依赖类型与自身，不能把解析器带进根入口。
    const errors = "src/ast/errors.ts";
    expect(
      moduleReferences(errors, readFileSync(errors, "utf8")).filter((ref) => ref.kind === "value"),
    ).toEqual([]);
  });

  it("keeps devtools independent from parser orchestration and the render pipeline", () => {
    const sources = readSourceFiles("src/devtools");
    expect(sources.length).toBeGreaterThan(0);
    for (const { file, specifier } of valueReferences("src/devtools")) {
      expect(specifier, `${file}: ${specifier}`).not.toMatch(
        /(?:^|\/)(?:parse|configs|normalize|hast|view)(?:\/|$)/u,
      );
      expect(specifier, `${file}: ${specifier}`).not.toMatch(/^react-dom(?:\/|$)/u);
    }
  });

  it("keeps expand independent from the default parser, HAST and view", () => {
    for (const { file, specifier } of valueReferences("src/expand")) {
      expect(specifier, file).not.toMatch(/(?:^|\/)(?:parse|configs|hast|view|unified)(?:\/|$)/u);
    }
  });
});
