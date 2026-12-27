import { describe, expect, it } from "vitest";
import parserPackage from "../../package.json" with { type: "json" };
import {
  DEFAULT_MAX_SOURCE_LENGTH,
  createWikiparser,
  createWikitextParser,
  parseWikitext,
  WikitextParseError,
  type WikitextParserAdapter,
  type WikitextSyntaxNode,
  type WikitextSyntaxRoot,
} from "react-wikitext/parse";
import {
  AST_SCHEMA_VERSION,
  flattenNodes,
  getSourceText,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
} from "react-wikitext/ast";
import { createPositionIndex } from "@/core/source/position";
import { cloneConfig } from "../helpers/parse";

function emptySyntax(source: string): WikitextSyntaxRoot {
  const position = createPositionIndex(source).position([0, source.length]);
  return {
    id: "0",
    type: "root",
    range: [0, source.length],
    position,
    props: {},
    attributes: [],
    children: [],
  };
}

function syntaxWithChildren(source: string, count: number): WikitextSyntaxRoot {
  const root = emptySyntax(source);
  const empty = createPositionIndex(source).position([0, 0]);
  return {
    ...root,
    children: Array.from({ length: count }, (_, index) => ({
      id: `0.${index}`,
      type: "text",
      range: [0, 0] as [number, number],
      position: empty,
      props: {},
      attributes: [],
      children: [],
    })),
  };
}

function parseError(run: () => unknown): WikitextParseError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(WikitextParseError);
    return error as WikitextParseError;
  }
  throw new Error("Expected parsing to throw WikitextParseError.");
}

describe("parseWikitext", () => {
  it("normalizes CRLF and records metadata", () => {
    const parser = createWikiparser({ config: cloneConfig() });
    const doc = parser.parse("a\r\nb", { pageName: "Page" });
    expect(doc.source).toBe("a\nb");
    expect(doc.meta).toMatchObject({
      astSchemaVersion: AST_SCHEMA_VERSION,
      parser: "react-wikitext",
      parserVersion: parserPackage.version,
      pageName: "Page",
      sourceNormalized: true,
      originalLength: 4,
      retainSyntax: false,
    });
    expect(doc.syntax).toBeUndefined();
  });

  it("exposes effective options and records them in the snapshot", () => {
    const parser = createWikiparser({
      defaults: { maxDepth: 10, pageName: "Default" },
    });
    const resolved = parser.resolveOptions({ maxSemanticNodes: 20 });
    expect(resolved).toMatchObject({
      maxDepth: 10,
      maxSemanticNodes: 20,
      maxSourceLength: DEFAULT_MAX_SOURCE_LENGTH,
      pageName: "Default",
      retainSyntax: false,
    });
    expect(parser.resolveOptions({ pageName: "Override" }).pageName).toBe("Override");
    expect(parser.resolveOptions({ retainSyntax: true }).retainSyntax).toBe(true);

    const document = parser.parse("text", { maxSemanticNodes: 20 });
    expect(document.meta.limits).toEqual({
      maxSourceLength: resolved.maxSourceLength,
      maxSyntaxNodes: resolved.maxSyntaxNodes,
      maxSemanticNodes: 20,
      maxDepth: 10,
    });
  });

  it("snapshots defaults and validates against limits independent of adapter changes", () => {
    const defaults = { maxSyntaxNodes: 2, pageName: "Before" };
    const parser = createWikitextParser(
      {
        name: "test",
        version: "1",
        parse(source, context) {
          Object.assign(context.limits!, { maxSyntaxNodes: 100 });
          return syntaxWithChildren(source, 2);
        },
      },
      { defaults },
    );
    defaults.maxSyntaxNodes = 100;
    defaults.pageName = "After";
    expect(parser.resolveOptions()).toMatchObject({ maxSyntaxNodes: 2, pageName: "Before" });
    expect(parseError(() => parser.parse("test")).code).toBe("SOURCE_TOO_COMPLEX");
  });

  it("uses an injected adapter with normalized source and page context", () => {
    const calls: Array<{ source: string; pageName?: string }> = [];
    const adapter: WikitextParserAdapter = {
      name: "custom",
      version: "9.9.9",
      parse(source, context) {
        calls.push({
          source,
          ...(context.pageName === undefined ? {} : { pageName: context.pageName }),
        });
        return emptySyntax(source);
      },
    };
    const parser = createWikitextParser(adapter);
    const doc = parser.parse("a\r\nb", { pageName: "Demo", retainSyntax: true });
    expect(doc.source).toBe("a\nb");
    expect(calls).toEqual([{ source: "a\nb", pageName: "Demo" }]);
    expect(doc.meta.parser).toBe("custom");
    expect(doc.meta.parserVersion).toBe("9.9.9");
    expect(doc.syntax).toBeDefined();
  });

  it("passes the effective limits to the adapter in override order", () => {
    const seen: Array<{ maxSyntaxNodes: number; maxDepth: number } | undefined> = [];
    const adapter: WikitextParserAdapter = {
      name: "limits",
      version: "1",
      parse(source, context) {
        seen.push(context.limits);
        return emptySyntax(source);
      },
    };
    const parser = createWikitextParser(adapter, {
      defaults: { maxSyntaxNodes: 10, maxDepth: 5 },
    });
    parser.parse("a");
    parser.parse("a", { maxSyntaxNodes: 7 });
    parser.parse("a", { maxDepth: 3 });
    expect(seen).toEqual([
      { maxSyntaxNodes: 10, maxDepth: 5 },
      { maxSyntaxNodes: 7, maxDepth: 5 },
      { maxSyntaxNodes: 10, maxDepth: 3 },
    ]);
  });

  it("still rejects an over-budget tree from an adapter that ignores limits", () => {
    const adapter: WikitextParserAdapter = {
      name: "wide",
      version: "1",
      parse(source) {
        return syntaxWithChildren(source, 3);
      },
    };
    const parser = createWikitextParser(adapter);
    expect(parseError(() => parser.parse("a", { maxSyntaxNodes: 2 })).code).toBe(
      "SOURCE_TOO_COMPLEX",
    );
  });

  it(
    "lets the default adapter construct a tree above the default budget when configured",
    { tags: ["slow"], timeout: 60_000 },
    () => {
      const source = "* x\n".repeat(18_000);
      expect(() => parseWikitext(source)).toThrowError(WikitextParseError);
      const document = parseWikitext(source, {
        maxSyntaxNodes: 200_000,
        maxSemanticNodes: 200_000,
        retainSyntax: true,
      });
      expect(document.source).toHaveLength(72_000);
      let syntaxCount = 0;
      const countSyntax = (node: WikitextSyntaxNode): void => {
        syntaxCount++;
        for (const child of node.children) {
          countSyntax(child);
        }
      };
      countSyntax(document.syntax!);
      expect(syntaxCount).toBeGreaterThan(50_000);
      expect(flattenNodes(document.ast).length).toBeGreaterThan(30_000);
      expect(document.meta.parser).toBe("react-wikitext");
    },
  );

  it("rejects invalid configs", () => {
    expect(parseError(() => createWikiparser({ config: {} as never })).code).toBe("INVALID_CONFIG");
  });

  it("rejects sources over the length limit", () => {
    const error = parseError(() => parseWikitext("abcd", { maxSourceLength: 3 }));
    expect(error.code).toBe("SOURCE_TOO_LONG");
  });

  it("wraps adapter failures with a cause", () => {
    const cause = new Error("boom");
    const adapter: WikitextParserAdapter = {
      name: "failing",
      version: "1",
      parse() {
        throw cause;
      },
    };
    const parser = createWikitextParser(adapter);
    const error = parseError(() => parser.parse("a"));
    expect(error.code).toBe("PARSE_FAILED");
    expect(error.cause).toBe(cause);
  });

  it("rejects an invalid syntax tree", () => {
    const adapter: WikitextParserAdapter = {
      name: "invalid",
      version: "1",
      parse() {
        return undefined as never;
      },
    };
    const parser = createWikitextParser(adapter);
    expect(() => parser.parse("a")).toThrowError(WikitextParseError);
  });

  it("restores a table after an indented list marker separated by a comment", () => {
    const source =
      ':<!--x-->: {| class="wikitable"\n| <!--inside--> [[Target|link]]\n|}\nAfter\n{| class="wikitable"\n| [[Next|next]]\n|}';
    const syntax = parseWikitext(source, { retainSyntax: true }).syntax!;
    const nodes = flattenSyntax(syntax);
    const tables = nodes.filter((node) => node.type === "table");

    expect(tables.map((node) => source.slice(...node.range))).toEqual([
      '{| class="wikitable"\n| <!--inside--> [[Target|link]]\n|}',
      '{| class="wikitable"\n| [[Next|next]]\n|}',
    ]);
    expect(
      nodes.filter((node) => node.type === "comment").map((node) => source.slice(...node.range)),
    ).toEqual(["<!--x-->", "<!--inside-->"]);
    expect(
      nodes.filter((node) => node.type === "link").map((node) => source.slice(...node.range)),
    ).toEqual(["[[Target|link]]", "[[Next|next]]"]);
    expect(new Set(nodes.map((node) => node.id)).size).toBe(nodes.length);
    for (const node of nodes) {
      expect(node.position.start.offset).toBe(node.range[0]);
      expect(node.position.end.offset).toBe(node.range[1]);
    }
  });

  it("keeps an ideographic space before a table marker as literal text", () => {
    const source =
      '::　{| [[Target|link]]\n| a\n|}\nAfter\n{| class="wikitable"\n| [[Next|next]]\n|}';
    const syntax = parseWikitext(source, { retainSyntax: true }).syntax!;
    const nodes = flattenSyntax(syntax);
    const marker = nodes.find((node) => node.type === "text" && node.props.data === "{| ")!;
    const link = nodes.find((node) => node.type === "link")!;

    const tables = nodes.filter((node) => node.type === "table");
    expect(tables.map((node) => source.slice(...node.range))).toEqual([
      '{| class="wikitable"\n| [[Next|next]]\n|}',
    ]);
    expect(source.slice(...marker.range)).toBe(marker.props.data);
    expect(source.slice(...link.range)).toBe("[[Target|link]]");
    expect(
      nodes.filter((node) => node.type === "link").map((node) => source.slice(...node.range)),
    ).toEqual(["[[Target|link]]", "[[Next|next]]"]);
  });

  it("restores a table when a comment precedes its indentation prefix", () => {
    const source = "<!--lead-->:<!--x-->: {|\n| [[Target|link]]\n|}";
    const nodes = flattenSyntax(parseWikitext(source, { retainSyntax: true }).syntax!);
    const table = nodes.find((node) => node.type === "table")!;

    expect(source.slice(...table.range)).toBe("{|\n| [[Target|link]]\n|}");
    expect(
      nodes.filter((node) => node.type === "comment").map((node) => source.slice(...node.range)),
    ).toEqual(["<!--lead-->", "<!--x-->"]);
  });

  it.each([
    ":<!--a-->: {|\n| A\n|}\n:<!--b-->: {|\n| B\n|}",
    ":<!--a-->: {|\n| A\n:<!--b-->: {|\n| B\n|}\n| C\n|}",
    "::　{| <!--inside--> [[A|a]]\n| B\n|}\n:<!--x-->: {|\n| C\n|}",
  ])("preserves source ranges across multiple table candidates: %s", (source) => {
    const syntax = parseWikitext(source, { retainSyntax: true }).syntax!;
    const nodes = flattenSyntax(syntax);

    expect(nodes.some((node) => node.type === "table")).toBe(true);
    expect(nodes.filter((node) => node.type === "comment")).toHaveLength(2);
    expect(syntax.children.map((node) => source.slice(...node.range)).join("")).toBe(source);
    for (const node of nodes) {
      expect(node.position.start.offset).toBe(node.range[0]);
      expect(node.position.end.offset).toBe(node.range[1]);
      if (node.type === "text") expect(source.slice(...node.range)).toBe(node.props.data);
      for (const child of node.children) {
        expect(child.range[0]).toBeGreaterThanOrEqual(node.range[0]);
        expect(child.range[1]).toBeLessThanOrEqual(node.range[1]);
      }
    }
  });

  it.each([
    ["NUL", 0],
    ["DEL", 0x7f],
  ] as const)("preserves text after a %s in syntax and snapshots", (_name, code) => {
    const control = String.fromCharCode(code);
    const newline = String.fromCharCode(10);
    const sources = ["a" + control + "b", "a" + control + newline + "b", "a" + control + "[[X]]b"];

    for (const source of sources) {
      const parsed = parseWikitext(source, { retainSyntax: true });
      const syntax = parsed.syntax!;
      expect(syntax.children.map((node) => source.slice(...node.range)).join("")).toBe(source);
      expect(
        flattenSyntax(syntax)
          .filter((node) => node.type === "text")
          .every((node) => source.slice(...node.range) === node.props.data),
      ).toBe(true);

      const textNodes = flattenNodes(parsed.ast).filter((node) => node.type === "text");
      expect(textNodes.some((node) => node.value.includes(control))).toBe(true);
      expect(textNodes.some((node) => node.value.includes("b"))).toBe(true);
      const trailing = textNodes.find((node) => node.value.endsWith("b"));
      expect(trailing).toBeDefined();
      expect(getSourceText(parsed, trailing!)).toContain("b");

      const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(parsed));
      expect(restored.source).toBe(source);
      expect(
        flattenNodes(restored.ast).some((node) => node.type === "text" && node.value.includes("b")),
      ).toBe(true);
    }
  });

  it("preserves NUL after the entire private-use area", () => {
    const privateUse = Array.from({ length: 0x1900 }, (_, index) =>
      String.fromCharCode(0xe000 + index),
    ).join("");
    const source = "a" + privateUse + String.fromCharCode(0) + "b";
    const parsed = parseWikitext(source, { retainSyntax: true });

    expect(
      flattenSyntax(parsed.syntax!).some(
        (node) => typeof node.props.data === "string" && node.props.data.endsWith("b"),
      ),
    ).toBe(true);
    expect(
      flattenNodes(parsed.ast).some((node) => node.type === "text" && node.value.endsWith("b")),
    ).toBe(true);
  });

  it("preserves noncharacters next to controls", () => {
    const occupied = [
      ...Array.from({ length: 0x1900 }, (_, index) => 0xe000 + index),
      ...Array.from({ length: 0x20 }, (_, index) => 0xfdd0 + index),
      0xffff,
    ]
      .map((code) => String.fromCharCode(code))
      .join("");
    const source = occupied + String.fromCharCode(0) + "b";
    const parsed = parseWikitext(source, { retainSyntax: true });
    const textNodes = flattenNodes(parsed.ast).filter((node) => node.type === "text");

    expect(textNodes.some((node) => node.value.includes(String.fromCharCode(0)))).toBe(true);
    expect(textNodes.at(-1)?.value.endsWith("b")).toBe(true);
  });

  it("preserves NUL and DEL together", () => {
    const nul = String.fromCharCode(0);
    const del = String.fromCharCode(0x7f);
    const source = "a" + nul + "b" + del + "c";
    const parsed = parseWikitext(source, { retainSyntax: true });
    const textNodes = flattenNodes(parsed.ast).filter((node) => node.type === "text");

    expect(parsed.syntax!.children.map((node) => source.slice(...node.range)).join("")).toBe(
      source,
    );
    expect(textNodes.map((node) => node.value).join("")).toBe(source);
  });

  it("requires no reserved code units for parsing control characters", () => {
    const markers = [
      ...Array.from({ length: 0x1900 }, (_, index) => 0xe000 + index),
      ...Array.from({ length: 0x20 }, (_, index) => 0xfdd0 + index),
      0xfffe,
      0xffff,
    ]
      .map((code) => String.fromCharCode(code))
      .join("");
    const source = markers + String.fromCharCode(0, 127);
    const doc = parseWikitext(source, { retainSyntax: true });
    expect(doc.syntax!.children[0]?.props.data).toBe(source);
    expect(restoreWikitextSnapshot(serializeWikitextSnapshot(doc)).source).toBe(source);
  });
});

function flattenSyntax(node: WikitextSyntaxNode): WikitextSyntaxNode[] {
  return [node, ...node.children.flatMap(flattenSyntax)];
}
