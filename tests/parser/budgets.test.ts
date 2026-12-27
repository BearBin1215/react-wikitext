import { describe, expect, it, vi } from "vitest";
import {
  createWikitextParser,
  createWikiparser,
  parseWikitext,
  WikitextParseError,
  type WikitextParserAdapter,
  type WikitextSyntaxRoot,
} from "react-wikitext/parse";
import { MINIMUM_CONFIG } from "../helpers/configs";
import { normalizeConfig } from "@/site/config";
import { createPositionIndex } from "@/core/source/position";
import type { ParserConfig } from "react-wikitext/configs";
import { converter } from "@/parser/scanner/inline";
import { scanLink } from "@/parser/scanner/links";
import { createPairs } from "@/parser/scanner/pairs";
import { scanSyntax } from "@/parser/scanner/scan";
import { scanTable } from "@/parser/scanner/tables";
import { scanTag } from "@/parser/scanner/tags";

function emptyRoot(source: string): WikitextSyntaxRoot {
  return {
    id: "0",
    type: "root",
    range: [0, source.length],
    position: createPositionIndex(source).position([0, source.length]),
    props: {},
    attributes: [],
    children: [],
  };
}

function adapterWith(root: WikitextSyntaxRoot): WikitextParserAdapter {
  return { name: "fixture", version: "1", parse: () => root };
}

function parseError(run: () => unknown): WikitextParseError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(WikitextParseError);
    return error as WikitextParseError;
  }
  throw new Error("Expected a WikitextParseError.");
}

describe("parse budgets", () => {
  it("counts reconstructed formatting once per nonempty paragraph", () => {
    const source = "<b><i>A\n\nB\n\n</i></b>C";
    expect(parseWikitext(source, { maxSemanticNodes: 11 }).ast.children).toHaveLength(3);
    expect(parseError(() => parseWikitext(source, { maxSemanticNodes: 10 })).code).toBe(
      "SOURCE_TOO_COMPLEX",
    );
    const many = "<b><i>".repeat(10) + "x\n\n".repeat(100);
    expect(parseError(() => parseWikitext(many, { maxSemanticNodes: 100 })).code).toBe(
      "SOURCE_TOO_COMPLEX",
    );
  });

  it("enforces construction budgets for many empty template parameters", () => {
    const parser = createWikiparser();
    const source = `{{T${"|".repeat(90_000)}}}`;
    expect(parseError(() => parser.compile(source, { maxSyntaxNodes: 30 })).code).toBe(
      "SOURCE_TOO_COMPLEX",
    );
  });

  it("reserves pending fields across siblings before scanning subsequent calls", () => {
    const config = normalizeConfig();
    const calls = vi.spyOn(config.functionHook, "includes");
    const source = "{{#if:1|yes|no}}".repeat(10);
    // 每个调用及其字段占 15 个节点。根与两个调用恰好用完预算，第三个调用应立即停止扫描。
    const limits = { maxSyntaxNodes: 31, maxDepth: 20 };
    expect(
      parseError(() => scanSyntax(config, { source, limits }, createPositionIndex(source))).code,
    ).toBe("SOURCE_TOO_COMPLEX");
    expect(calls).toHaveBeenCalledTimes(3);
  });

  it("does not reserve discarded HTML attributes inside a references list", () => {
    const config = normalizeConfig();
    config.ext = ["references"];
    config.html[0].push("ref");
    const source = '<references><ref class="x" title="y">hidden</ref></references>';
    const parser = createWikiparser({ config });
    const list = parser.compile(source, { maxSyntaxNodes: 6 }).syntax.children[0]!;
    expect(list.children[1]!.children[0]?.type).toBe("noinclude");
  });

  it.each([
    ["table cells", scanTable, "{|\n|" + "data ||".repeat(100) + "end\n|}"],
    ["table rows", scanTable, "{|\n" + "|-\n".repeat(100) + "|}"],
    ["attributes across cells", scanTable, "{|\n| class=a | A || class=b | B\n|}"],
    ["file options", scanLink, "[[File:A.svg" + "|alt=logo".repeat(100) + "]]"],
    ["gallery lines", scanTag, "<gallery>" + "A.jpg\n".repeat(100) + "</gallery>"],
    ["attributes", scanTag, "<span" + " class=box".repeat(100) + ">"],
    ["converter flags", converter, "-{" + "A;".repeat(100) + "R|x}-"],
    ["converter rules", converter, "-{" + "zh-cn:a;".repeat(100) + "zh-tw:b}-"],
  ])(
    "checks the budget while constructing %s before returning the parent token",
    (_, scan, source) => {
      const config = normalizeConfig();
      const context = {
        source,
        config,
        ...createPairs({ source, config }),
        requireNodes(minimum: number) {
          if (minimum > 20) throw new WikitextParseError("SOURCE_TOO_COMPLEX", "Over budget");
        },
      };
      expect(parseError(() => scan(context, 0, source.length)).code).toBe("SOURCE_TOO_COMPLEX");
    },
  );

  it.each([
    ["", 2],
    ["{{T|}}", 8],
    ["{{T||=|a=}}", 18],
    ["{{{a|}}}", 6],
    ["<references></references>", 5],
    ["{{T|{{U|}}}}", 14],
    ["<ref></ref>", 5],
    ["{|\n| A || B\n|-\n| C\n|}", 29],
    ["<gallery>\nA.png|alt=Text\nB.png\n</gallery>", 14],
    ['<span title="Caption" hidden>', 16],
    ["[[File:A.pdf|page 3|upright|thumb]]", 8],
    ["<references>[[File:A.pdf|page 3|upright|thumb]]</references>", 6],
    ["-{}-", 6],
    ["-{A;;;;;;;;;;;;;;;;;;;;B}-", 6],
    ["-{R;H;|x=>zh-cn:a;zh-tw:b;}-", 24],
  ])("accepts the exact syntax budget for %s", (source, maxSyntaxNodes) => {
    const parser = createWikiparser();
    expect(parser.compile(source, { maxSyntaxNodes }).syntax.children).toHaveLength(1);
    expect(
      parseError(() => parser.compile(source, { maxSyntaxNodes: maxSyntaxNodes - 1 })).code,
    ).toBe("SOURCE_TOO_COMPLEX");
  });

  it("replaces reservations just once for nested calls alongside pending siblings", () => {
    const source = "{{T|{{A|}}}}{{B|}}";
    const parser = createWikiparser();
    expect(parser.compile(source, { maxSyntaxNodes: 21 }).syntax.children).toHaveLength(2);
    expect(parseError(() => parser.compile(source, { maxSyntaxNodes: 20 })).code).toBe(
      "SOURCE_TOO_COMPLEX",
    );
  });

  it("validates deeply nested programs against the requested depth and rechecks a lower limit", () => {
    const parser = createWikiparser();
    const source = "{{T|".repeat(3_000) + "x" + "}}".repeat(3_000);
    const program = parser.compile(source, { maxDepth: 9_001, maxSyntaxNodes: 18_002 });
    expect(program.syntax.children[0]?.type).toBe("template");
    expect(
      parseError(() => parser.compile(source, { maxDepth: 9_001, maxSyntaxNodes: 18_001 })).code,
    ).toBe("SOURCE_TOO_COMPLEX");
    expect(parseError(() => parser.build(program, { maxDepth: 9_000 })).code).toBe(
      "SOURCE_TOO_COMPLEX",
    );
  });

  it.each([
    ["maxSourceLength", { maxSourceLength: Number.NaN }],
    ["maxSourceLength", { maxSourceLength: Number.POSITIVE_INFINITY }],
    ["maxSyntaxNodes", { maxSyntaxNodes: Number.NaN }],
    ["maxSemanticNodes", { maxSemanticNodes: Number.POSITIVE_INFINITY }],
    ["maxDepth", { maxDepth: -1 }],
    ["maxDepth", { maxDepth: 1.5 }],
    ["maxSourceLength", { maxSourceLength: 0 }],
    ["maxDepth", { maxDepth: 0 }],
  ])("rejects an invalid %s", (_name, options) => {
    expect(parseError(() => parseWikitext("a", options)).code).toBe("INVALID_CONFIG");
  });

  it("rejects invalid default budgets when the parser is created", () => {
    expect(
      parseError(() =>
        createWikitextParser(adapterWith(emptyRoot("a")), {
          defaults: { maxDepth: Number.NaN },
        }),
      ).code,
    ).toBe("INVALID_CONFIG");
  });

  it("rejects a syntax tree whose root is not a root", () => {
    const root = { ...emptyRoot("a"), type: "text" } as unknown as WikitextSyntaxRoot;
    expect(parseError(() => createWikitextParser(adapterWith(root)).parse("a")).code).toBe(
      "PARSE_FAILED",
    );
  });

  it("rejects a root without children", () => {
    const root = { ...emptyRoot("a"), children: undefined } as unknown as WikitextSyntaxRoot;
    expect(parseError(() => createWikitextParser(adapterWith(root)).parse("a")).code).toBe(
      "PARSE_FAILED",
    );
  });

  it("rejects non-finite ranges", () => {
    const root = emptyRoot("a");
    const broken = {
      ...root,
      children: [
        {
          ...root,
          id: "0.0",
          type: "text",
          range: [Number.NaN, 1],
        },
      ],
    } as unknown as WikitextSyntaxRoot;
    expect(parseError(() => createWikitextParser(adapterWith(broken)).parse("a")).code).toBe(
      "PARSE_FAILED",
    );
  });

  it("rejects a position that disagrees with the range", () => {
    const root = emptyRoot("abc");
    const broken = {
      ...root,
      children: [
        {
          ...root,
          id: "0.0",
          type: "text",
          range: [1, 2],
        },
      ],
    } as unknown as WikitextSyntaxRoot;
    expect(parseError(() => createWikitextParser(adapterWith(broken)).parse("abc")).code).toBe(
      "PARSE_FAILED",
    );
  });
});

describe("normalize depth budget", () => {
  it("rejects extreme list prefixes with a library error instead of RangeError", () => {
    const error = parseError(() => parseWikitext(`${"*".repeat(3_000)} x`));
    expect(error.code).toBe("SOURCE_TOO_COMPLEX");
  });

  it("stops nesting block HTML at the effective maxDepth", () => {
    const source = `${"<div>".repeat(8)}x${"</div>".repeat(8)}`;
    expect(parseError(() => parseWikitext(source, { maxDepth: 5 })).code).toBe(
      "SOURCE_TOO_COMPLEX",
    );
  });

  it("keeps deeply nested block HTML instead of truncating it silently", () => {
    const depth = 24;
    const document = parseWikitext(`${"<div>".repeat(depth)}x${"</div>".repeat(depth)}`);
    let node = document.ast.children[0];
    let levels = 0;
    while (node && node.type === "htmlElement") {
      levels++;
      node = node.children[0];
    }
    expect(levels).toBe(depth);
  });
});

function minimumConfig(): ParserConfig {
  return structuredClone(MINIMUM_CONFIG) as ParserConfig;
}

describe("parser config tuples", () => {
  const base = minimumConfig;

  it.each([
    ["doubleUnderscore", { doubleUnderscore: [null, [], {}, {}] }],
    ["doubleUnderscore", { doubleUnderscore: [[], [], null, {}] }],
    ["doubleUnderscore", { doubleUnderscore: [["toc", 1], [], {}, {}] }],
    ["parserFunction", { parserFunction: [null, {}, [], []] }],
    ["parserFunction", { parserFunction: [{}, {}, null, []] }],
    ["html", { html: [[], null, []] }],
    ["ext", { ext: [null] }],
  ])("rejects malformed %s tuple elements", (_field, override) => {
    const config = { ...base(), ...override } as unknown as ParserConfig;
    expect(parseError(() => normalizeConfig(config)).code).toBe("INVALID_CONFIG");
  });
});
