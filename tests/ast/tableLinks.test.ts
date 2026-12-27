import { describe, expect, it } from "vitest";
import { flattenNodes, getSourceText, toPlainText } from "react-wikitext/ast";
import { createWikiparser } from "react-wikitext/parse";
import { compileWikitext } from "../helpers/expand";
import { expectSyntaxRanges, syntaxNodes } from "../helpers/syntax";

const parser = createWikiparser();

describe("internal links across table cells", () => {
  it("keeps each cell's attributes and source without turning a continued URL into a link", () => {
    const source = "{|\n| class=one | [[A|a || class=two | https://example.org]]\n|}";
    const direct = parser.parse(source);
    const nodes = flattenNodes(direct.ast);
    const cells = nodes.filter((node) => node.type === "tableCell");
    expect(cells.map((cell) => cell.attributes)).toEqual([
      [{ name: "class", value: "one" }],
      [{ name: "class", value: "two" }],
    ]);
    expect(cells.map(toPlainText)).toEqual(["a", "https://example.org"]);
    const links = nodes.filter((node) => node.type === "link");
    expect(links).toMatchObject([{ kind: "internal", target: "A" }]);
    expect(getSourceText(direct, links[0]!)).toBe("[[A|a");
    expect(
      nodes.filter((node) => node.type === "text").map((node) => getSourceText(direct, node)),
    ).toEqual(["a", "https://example.org"]);

    const program = parser.compile(source);
    const syntax = syntaxNodes(program.syntax);
    expectSyntaxRanges(source, syntax);
    expect(
      syntax.filter((node) => node.type === "link").map((node) => source.slice(...node.range)),
    ).toEqual(["[[A|a"]);
    expect(parser.build(structuredClone(program))).toEqual(direct.ast);
  });

  it.each([
    ["| [[A|a<!-- || -->b<nowiki>||</nowiki>c]] || d", ["ab||c", "d"], ["A"]],
    ["| [[A|a|b !! c]] || d", ["a|b !! c", "d"], ["A"]],
    ["| [[A|a || b || c]] |d", ["[[A|a", "b", "d"], []],
    ["| [[A__TOC__B|a || b || c]]", ["[[AB|a", "b", "c]]"], []],
    ["| [[:File:A|a || b]]more", ["a", "bmore"], [":File:A"]],
    ["| [[A|a || b\n* c]]", ["a", "b * c"], ["A"]],
    ["! [[A|a !! b]] [[B|c || d]]", ["a", "b c", "d"], ["A", "B"]],
    ["| [[A||b]]", ["[[A", "b]]"], []],
    ["| [[A\n|b]]", ["[[A", "b]]"], []],
    ["| [[A|a || b", ["[[A|a", "b"], []],
  ] as const)("respects protected separators and link boundaries in %j", (row, values, targets) => {
    const nodes = flattenNodes(parser.parse("{|\n" + row + "\n|}").ast);
    const cells = nodes.filter((node) => node.type === "tableCell");
    expect(cells.map(toPlainText)).toEqual(values);
    expect(nodes.filter((node) => node.type === "link").map((link) => link.target)).toEqual(
      targets,
    );
  });

  it.each(["Category:Cat", "File:Pic.jpg"])("keeps the full %s field inside one cell", (name) => {
    const link = "[[" + name + "|a||b\n| c]]";
    const source = "{|\n| " + link + " || after\n|}";
    const nodes = syntaxNodes(parser.compile(source).syntax);
    expect(nodes.filter((node) => node.type === "td")).toHaveLength(2);
    const field = nodes.find((node) => node.type === "category" || node.type === "file");
    expect(source.slice(...field!.range)).toBe(link);
  });

  it.each(["b\n{|\n| https://example.org\n|}\nc]]", "b\n{|\n| https://example.org]]\n|}\nc"])(
    "keeps nested tables in the continuation %j",
    (label) => {
      const source = "{|\n| [[A|a || " + label + "\n|}";
      const program = parser.compile(source);
      expectSyntaxRanges(source, syntaxNodes(program.syntax));
      const nodes = flattenNodes(parser.build(program));
      expect(nodes.filter((node) => node.type === "table")).toHaveLength(2);
      expect(nodes.filter((node) => node.type === "link").map(toPlainText)).toEqual(["a"]);
      expect(nodes.filter((node) => node.type === "text").map(toPlainText)).toEqual([
        "a",
        "b",
        " ",
        "https://example.org",
        "c",
      ]);
    },
  );

  it.each([
    "{| class=x]]\n| z\n|}",
    "{|\n|- class=x]]\n| z\n|}",
    "{|\n| x]] | z\n|}",
    "{|\n! y !! class=x]] | z\n|}",
    "{|\n| y\n{|\n|+ x]] | z\n|}\n|}",
  ])(
    "restores the entire label when nested attributes absorb its closing brackets in %j",
    (inner) => {
      const table = "{|\n| [[A|a || b\n" + inner + "\nc\n|}";
      // 再嵌套一层，覆盖已有内表终点缓存的路径。
      for (const source of [table, "{|\n| outer\n" + table + "\n|}"]) {
        const program = parser.compile(source);
        const syntax = syntaxNodes(program.syntax);
        expectSyntaxRanges(source, syntax);
        expect(syntax.some((part) => part.type === "link" || part.type === "link-label")).toBe(
          false,
        );
        const nodes = flattenNodes(parser.build(program));
        expect(nodes.some((node) => node.type === "link")).toBe(false);
        expect(nodes.filter((node) => node.type === "text").map(toPlainText)).toContain("[[A|a");
      }
    },
  );

  it("ends the label in text between table rows", () => {
    const { ast } = parser.parse("{|\n| [[A|x || y\n|-\nz]]\n|}");
    const nodes = flattenNodes(ast);
    expect(nodes.filter((node) => node.type === "link").map(toPlainText)).toEqual(["x"]);
    expect(nodes.filter((node) => node.type === "text").map(toPlainText)).toEqual(["x", "y", "z"]);
  });

  it("preserves link pipes in template arguments and splits cells only after expansion", async () => {
    const label = "[[A|a || b\nc]]";
    const source = "{|\n| " + label + " || next\n|}";
    const { snapshot } = await compileWikitext("{|\n| {{Echo|" + label + "}} || next\n|}", {
      parser,
      retainSyntax: true,
      templates: { "Template:Echo": "{{{1}}}" },
    });
    expect(snapshot.source).toBe(source);
    const program = parser.compile(source);
    expect(snapshot.syntax).toEqual(program.syntax);
    expect(snapshot.ast).toEqual(parser.build({ ...program, sourceId: snapshot.activeSourceId }));
    const cells = flattenNodes(snapshot.ast).filter((node) => node.type === "tableCell");
    expect(cells.map(toPlainText)).toEqual(["a", "b c || next"]);
  });
});
