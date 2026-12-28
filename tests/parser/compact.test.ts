import { describe, expect, it } from "vitest";
import {
  flattenNodes,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
} from "react-wikitext/ast";
import { createWikiparser } from "react-wikitext/parse";
import { scanSyntax } from "@/parser/scanner/scan";
import { createMediaWikiConfig, normalizeConfig } from "@/site/config";
import { compileWikitext } from "../helpers/expand";
import { deepInputCases, measureDeepInput } from "../performance/deep-inputs";
import { syntaxNodes } from "../helpers/syntax";

const parser = createWikiparser();

describe("compact syntax records", () => {
  it("omits debug coordinates on the direct path and keeps the same ranges and IDs", () => {
    const source = "== 甲😀 ==\n{|\n| {{A {{T}}|{{K}}=值}}\n|}";
    const { syntax, limits } = parser.compile(source);
    const records = scanSyntax(normalizeConfig(), { source, limits });
    expect(JSON.stringify(records)).toBe(
      JSON.stringify(syntax, (key, value) => (key === "position" ? undefined : value)),
    );
    expect(parser.parse(source).ast).toEqual(parser.parse(source, { retainSyntax: true }).ast);
  });

  it("bounds stored ID and name lengths independently of ancestor paths and inner text", () => {
    for (const sample of deepInputCases) {
      const sizes = measureDeepInput(parser, sample);
      expect(sizes.syntaxIdChars).toBeLessThanOrEqual(4 * sizes.syntaxNodes);
      expect(sizes.semanticIdChars).toBeLessThanOrEqual(4 * sizes.semanticNodes);
      expect(sizes.originSyntaxIdChars).toBeLessThanOrEqual(4 * sizes.semanticNodes);
      expect(sizes.syntaxTemplateNameChars + sizes.syntaxNamePartChars).toBeLessThanOrEqual(
        sample.innerChars + 12 * sample.depth,
      );
      expect(sizes.syntaxNamePartRanges).toBe(sample.innerChars === 1 ? 0 : sample.depth - 1);
    }
  });

  it.each([
    ...deepInputCases.filter(
      (row) => row.depth === 300 || (row.depth === 400 && row.innerChars === 10_000),
    ),
    { name: "deep-keys", source: "{{T|a ".repeat(200) + "x ".repeat(1000) + " =b}}".repeat(200) },
    { name: "toc-links", source: "[[A__TOC__https://example.org]] [[C__TOC__D]]\n== H ==" },
    { name: "hidden-toc", source: "[[File:A.png|alt=x__TOC__y]] [[C__TOC__D]]\n== H ==" },
    {
      name: "deep-link-targets",
      source: "[[A {{T|".repeat(100) + "x ".repeat(5000) + "}} ]]".repeat(100),
    },
  ])(
    "round-trips $name through compile, parse, expand and snapshot restoration",
    async ({ source, name }) => {
      const program = parser.compile(source);
      const direct = parser.parse(source);
      const retained = parser.parse(source, { retainSyntax: true });
      expect(direct.syntax).toBeUndefined();
      const syntax = JSON.stringify(program.syntax);
      const ast = JSON.stringify(direct.ast);
      expect(JSON.stringify(parser.build(JSON.parse(JSON.stringify(program))))).toBe(ast);
      expect(JSON.stringify(retained.syntax)).toBe(syntax);
      expect(JSON.stringify(retained.ast)).toBe(ast);
      const serialized = serializeWikitextSnapshot(retained);
      const restored = restoreWikitextSnapshot(JSON.parse(JSON.stringify(serialized)));
      expect(JSON.stringify(restored.syntax)).toBe(syntax);
      expect(JSON.stringify(restored.ast)).toBe(ast);
      const nodes = syntaxNodes(program.syntax);
      const ids = new Set(nodes.map((n) => n.id));
      expect(ids.size).toBe(nodes.length);
      expect(
        flattenNodes(direct.ast).every(
          (n) => n.origin?.syntaxId === undefined || ids.has(n.origin.syntaxId),
        ),
      ).toBe(true);
      if (name === "deep-keys" || name === "deep-link-targets") {
        const type = name === "deep-keys" ? "parameter" : "link";
        const dynamic = nodes.filter((n) => n.type === type && n.props.dynamic);
        expect(dynamic).toHaveLength(type === "link" ? 100 : 199);
        expect(dynamic.every((n) => n.props.name === undefined)).toBe(true);
        if (type === "parameter") {
          expect(flattenNodes(direct.ast).find((n) => n.type === "templateParameter")?.name).toBe(
            source.slice(4, -5).trim(),
          );
        }
      }
      const { snapshot } = await compileWikitext(source, { parser, retainSyntax: true });
      expect(snapshot.source).toBe(source);
      expect(JSON.stringify(snapshot.syntax)).toBe(syntax);
      const expected = parser.build({ ...program, sourceId: snapshot.activeSourceId });
      expect(JSON.stringify(snapshot.ast)).toBe(JSON.stringify(expected));
    },
  );
});

describe("names reconstructed from compact syntax", () => {
  it("preserves repeated underscores in the page name while normalizing the subpage", () => {
    const source = "{{/child__{{T|a__ b}}<!--hide--> __end__#Section}}";
    const { ast } = parser.parse(source, { pageName: "My__page" });
    expect(ast.children[0]).toMatchObject({
      type: "template",
      name: "My__page/child_{{T|a_b}}_end",
      displayName: "My__page/child_{{T|a_b}}_end",
    });
  });

  it("preserves the same unexpanded spelling in named keys and argument references", () => {
    const field = "  a<!--remove-->{{lc:K}} [[x]] &amp;　";
    const { ast } = parser.parse("{{T|" + field + "=x}} {{{" + field + "|y}}}");
    const nodes = flattenNodes(ast);
    const expected = "a{{lc:K}} [[x]] &amp;　";
    expect(nodes.find((n) => n.type === "templateParameter")?.name).toBe(expected);
    expect(nodes.find((n) => n.type === "argument")?.name).toBe(expected);
  });

  it("trims keys and strips comments without decoding entities or folding whitespace", () => {
    const source = "{{T|  a__<!--remove-->  {{K|x__ y}} &amp;  =x|  b<!--{{Ignored}}--> =y|tail}}";
    const { syntax, ast } = parser.parse(source, { retainSyntax: true });
    expect(syntax!.children[0]!.children.slice(1).map((field) => field.props)).toEqual([
      { dynamic: true, anon: false },
      { name: "b", anon: false },
      { name: "1", anon: true },
    ]);
    expect(ast.children[0]).toMatchObject({
      type: "template",
      children: [
        { name: "a__  {{K|x__ y}} &amp;", anonymous: false },
        { name: "b", anonymous: false },
        { name: "1", anonymous: true, index: 1 },
      ],
    });
  });

  it.each([
    { capitalLinks: true, stem: "Leaf" },
    { capitalLinks: false, stem: "leaf" },
  ])(
    "resolves dynamic names with custom namespaces and capitalLinks=$capitalLinks",
    ({ capitalLinks, stem }) => {
      const config = createMediaWikiConfig({
        capitalLinks,
        nsid: { pattern: 100, group: 14, asset: 6 },
        namespaces: { 100: "Site snippets", 14: "Topic group", 6: "Media file" },
        variants: ["zh"],
      });
      const site = createWikiparser({ config });
      const source =
        "{{pattern: leaf__{{T}}__&#38;__end#ignored}}\n" +
        "[[group: leaf%20{{T}}_ -{zh:x __ y}-_ %23ignored|  K &amp; L ]]" +
        "[[asset: leaf__{{T}}%20&amp;__icon.svg#ignored|lang=zh]]";
      const { ast } = site.parse(source);
      const nodes = flattenNodes(ast);
      expect(nodes.find((n) => n.type === "template")).toMatchObject({
        name: "Site_snippets:" + stem + "_{{T}}_&_end",
        displayName: stem + "_{{T}}_&_end",
      });
      expect(nodes.find((n) => n.type === "category")).toMatchObject({
        target: "Topic_group:" + stem + "_{{T}}_-{zh:x_y}-",
        sortKey: "K & L",
      });
      expect(nodes.find((n) => n.type === "file")).toMatchObject({
        name: stem + "_{{T}}_&_icon.svg",
        parameters: [{ name: "lang", value: "zh" }],
      });
      expect(site.build(site.compile(source))).toEqual(ast);
    },
  );

  it("keeps a static category name when only the fragment contains a call", () => {
    const { syntax, ast } = parser.parse("[[Category:leaf%23{{T}}]]", { retainSyntax: true });
    expect(syntax!.children[0]!.props).toEqual({ name: "Category:Leaf" });
    expect(flattenNodes(ast).find((n) => n.type === "category")?.target).toBe("Category:Leaf");
  });
});
