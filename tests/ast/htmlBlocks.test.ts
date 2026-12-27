import { describe, expect, it } from "vitest";
import { flattenNodes, type WikitextNode } from "react-wikitext/ast";
import { createWikiparser, parseWikitext } from "react-wikitext/parse";

function structure(node: WikitextNode): unknown {
  if (node.type === "text") return node.value;
  const name = node.type === "htmlElement" ? node.tag : node.type;
  return "children" in node ? [name, ...node.children.map(structure)] : [name];
}

describe("nested HTML block boundaries", () => {
  it.each([
    [
      "<ul><li>A<ul><li>B<li>C</ul><li>D</ul>",
      ["ul", ["li", "A", ["ul", ["li", "B"], ["li", "C"]]], ["li", "D"]],
    ],
    [
      "<dl><dt>A<dl><dt>B<dd>C</dl><dd>D</dl>",
      ["dl", ["dt", "A", ["dl", ["dt", "B"], ["dd", "C"]]], ["dd", "D"]],
    ],
    [
      "<table><tr><td>A<table><tr><th>B<td>C</table><td>D<tr><td>E</table>",
      [
        "table",
        ["tr", ["td", "A", ["table", ["tr", ["th", "B"], ["td", "C"]]]], ["td", "D"]],
        ["tr", ["td", "E"]],
      ],
    ],
    ["<div><b><ul>A</b>B</ul>C</div>", ["div", ["b"], ["ul", "A", "B"], "C"]],
    ["<div>x<div>y\n  ", ["div", "x", ["div", "y", "\n"]]],
    ["<div>x\n<references/></div>", ["div", "x", ["extension"]]],
    ["<ul>\n* a\n b</ul>", ["ul", ["list", ["listItem", "a"]], " b"]],
    ["<ul>\n* a\n b\n</ul>", ["ul", ["list", ["listItem", "a"]], " b", "\n"]],
    ["<div>\n* <div>A\nB</div>\n</div>", ["div", ["list", ["listItem", ["div", "A"]]], "B", "\n"]],
    [
      "<div>\n* <div>A\n <div>B</div>\n</div>\n</div>",
      ["div", ["list", ["listItem", ["div", "A"]]], ["div", "B"], "\n"],
    ],
    [
      "<blockquote><div>\n foo\n</div><div>bar</div></blockquote>",
      ["blockquote", ["div", ["paragraph", "foo", "\n"]], ["div", "bar"]],
    ],
  ] as const)("keeps each closing boundary within its container in %s", (source, expected) => {
    expect(structure(parseWikitext(source).ast)).toEqual(["root", expected]);
  });

  it("counts each directly nested block toward the depth limit", () => {
    const parser = createWikiparser();
    const source = "<ul><li>".repeat(480) + "x" + "</li></ul>".repeat(480);
    const program = parser.compile(source);
    const nodes = flattenNodes(parser.build(program, { maxDepth: 961 }));
    expect(nodes).toHaveLength(962);
    expect(nodes.at(-1)).toMatchObject({ type: "text", value: "x" });
    for (const maxDepth of [960, 128]) {
      expect(() => parser.build(program, { maxDepth })).toThrowError(
        expect.objectContaining({ code: "SOURCE_TOO_COMPLEX" }),
      );
    }
  });

  it.each([
    ["<div>x", "</div>", 961, "xy"],
    ["<div>x", "", 961, "xy"],
    ["<div>\nx\n", "</div>", 962, "y"],
  ] as const)(
    "builds deeply nested mixed content for %j ... %j",
    (open, close, maxDepth, value) => {
      const parser = createWikiparser();
      const source = open.repeat(960) + "y" + close.repeat(960);
      const program = parser.compile(source);
      const nodes = flattenNodes(parser.build(program, { maxDepth }));
      const containers = nodes.filter((node) => node.type === "htmlElement");
      expect(containers).toHaveLength(960);
      expect(containers.at(-1)?.origin).toMatchObject({
        start: 959 * open.length,
        end: 960 * open.length + 1 + close.length,
      });
      expect(nodes.at(-1)).toMatchObject({ type: "text", value });
      expect(() => parser.build(program, { maxDepth: maxDepth - 1 })).toThrowError(
        expect.objectContaining({ code: "SOURCE_TOO_COMPLEX" }),
      );
    },
  );

  it.each([
    ["<div>x<!--c-->", "</div>"],
    ["<div>x", ""],
    ["<div>x<ul>", "</div></ul>"],
  ])("visits each syntax range a bounded number of times for %j ... %j", (open, close) => {
    const parser = createWikiparser();
    function reads(depth: number) {
      const program = parser.compile(open.repeat(depth) + "y" + close.repeat(depth));
      let count = 0;
      const children = program.syntax.children.map((child) => ({
        ...child,
        get range() {
          count++;
          return child.range;
        },
      }));
      parser.build({ ...program, syntax: { ...program.syntax, children } });
      return count;
    }
    expect(reads(256)).toBeLessThan(reads(128) * 2.2);
  });

  it("uses the requested tree depth even for deeply nested wiki lists", () => {
    const source = "*".repeat(2048) + " item";
    const { ast } = parseWikitext(source, { maxDepth: 4097 });
    const nodes = flattenNodes(ast);
    expect(nodes).toHaveLength(4098);
    expect(nodes.at(-1)).toMatchObject({ type: "text", value: "item" });
    expect(nodes[1]?.origin).toMatchObject({ start: 2049, end: source.length });
  });
});

it("distinguishes standalone templates from a long line of adjacent templates", () => {
  const source = "{{T|x\ny}}\n" + "{{T}}".repeat(4_000) + "\n\u3000{{T}}\u3000";
  const templates = flattenNodes(parseWikitext(source).ast).filter(
    (node) => node.type === "template",
  );
  expect(templates).toHaveLength(4_002);
  expect(templates[0]?.block).toBe(true);
  expect(templates.at(-1)?.block).toBe(true);
  expect(templates.slice(1, -1).every((template) => !template.block)).toBe(true);
});
