import { describe, expect, it } from "vitest";
import { createMediaWikiConfig } from "@/configs";
import { createWikiparser, type WikitextSyntaxNode } from "@/parse";
import { createPairs } from "@/parse/native/pairs";
import { scanTable } from "@/parse/native/tables";

const parser = createWikiparser();

function descendants(node: WikitextSyntaxNode): WikitextSyntaxNode[] {
  return [node, ...node.children.flatMap(descendants)];
}

describe("block syntax boundaries", () => {
  it("keeps hidden markup and complete blank lines in the heading trail", () => {
    const source = "<noinclude>== [[Title|H]] ==</noinclude>__NOTOC__\n<!--blank-->\nBody";
    const { syntax } = parser.compile(source);
    const heading = syntax.children.find((child) => child.type === "heading")!;
    expect(heading.children.map((child) => source.slice(...child.range))).toEqual([
      " [[Title|H]] ",
      "</noinclude>__NOTOC__\n<!--blank-->",
    ]);
    expect(source.slice(heading.range[1])).toBe("\nBody");
  });

  it("keeps a switch on the following line outside the heading", () => {
    const source = "== H ==\n__NOTOC__\nText";
    const { syntax } = parser.compile(source);
    expect(source.slice(...syntax.children[0]!.range)).toBe("== H ==");
    expect(syntax.children.some((child) => child.type === "double-underscore")).toBe(true);
  });

  it("splits mixed definition prefixes and ignores nested colons", () => {
    const source = "*;#;: [[A:B]] {{T|x:y}} : one : two : three";
    const { syntax } = parser.compile(source);
    const prefixes = syntax.children.filter((child) => child.type === "list");
    const delimiters = syntax.children.filter((child) => child.type === "dd");
    expect(prefixes.map((part) => source.slice(...part.range))).toEqual(["*", ";#", ";: "]);
    expect(delimiters.map((part) => part.range[0])).toEqual([
      source.indexOf(": one"),
      source.indexOf(": two"),
    ]);
  });

  it.each([" :<!--a-->: ", "<!--a--> ::\t", ":<includeonly>x</includeonly>:", "__NOTOC__:"])(
    "recognizes the same indentation at the root and inside a table cell for %j",
    (prefix) => {
      const inner = "{|\n| nested\n|}";
      const outer = "{|\n| first\n" + prefix + inner + "\n| second\n|}";
      const source = prefix + outer + "\nAfter";
      const tables = descendants(parser.compile(source).syntax).filter(
        (part) => part.type === "table",
      );
      expect(tables.map((part) => source.slice(...part.range))).toEqual([outer, inner]);
    },
  );

  it.each([": : ", ": <!--a-->: ", "::　", "* ", "# "])(
    "keeps %j followed by a table marker literal in a cell and at the root",
    (prefix) => {
      const outer = "{|\n| first\n" + prefix + "{|\n| second\n|}";
      const source = prefix + "{|\n" + outer + "\nAfter";
      const tables = descendants(parser.compile(source).syntax).filter(
        (part) => part.type === "table",
      );
      expect(tables.map((part) => source.slice(...part.range))).toEqual([outer]);
    },
  );

  it("resumes after an indented nested table without splitting a multiline tag in its tail", () => {
    const inner = "{|\n| <nowiki>\n|}\n</nowiki>\n|}";
    const middle = "{|\n| middle\n <!--x--> ::\t" + inner + " tail <ref>\n|}\n</ref>\n| next\n|}";
    const outer = "{|\n| outer\n__NOTOC__: " + middle + "\n| next\n|}";
    const parts = descendants(parser.compile(outer).syntax);
    const tables = parts.filter((part) => part.type === "table");
    expect(tables.map((part) => outer.slice(...part.range))).toEqual([outer, middle, inner]);
    expect(
      tables.map((table) => table.children.filter((child) => child.type === "td").length),
    ).toEqual([2, 2, 1]);
  });

  it("bounds unclosed nested tables by the containing reference", () => {
    const inner = "{|\n| x";
    const middle = "{|\n| m\n" + inner;
    const outer = "{|\n| o\n" + middle;
    const sibling = "{|\n| s\n|}";
    const source = "<ref>\n" + outer + "</ref>\n" + sibling;
    const tables = descendants(parser.compile(source).syntax).filter(
      (part) => part.type === "table",
    );
    expect(tables.map((part) => source.slice(...part.range))).toEqual([
      outer,
      middle,
      inner,
      sibling,
    ]);
  });

  it.each([true, false])("visits the deepest table body at most twice (closed=%s)", (closed) => {
    const config = createMediaWikiConfig();
    const opening = "{|\n|\n";
    const depth = 100;
    const source =
      opening.repeat(depth) + "x<nowiki>\n|}\n</nowiki>" + (closed ? "\n|}".repeat(depth) : "");
    const pairs = createPairs({ source, config });
    const anchor = source.indexOf("<nowiki>");
    let visits = 0;
    const ctx = {
      source,
      config,
      ...pairs,
      close(start: number) {
        if (start === anchor) visits++;
        return pairs.close(start);
      },
      requireNodes() {},
    };
    for (let level = 0; level < depth; level++) {
      const end = closed ? source.length - 3 * level : source.length;
      expect(scanTable(ctx, opening.length * level, end).end).toBe(end);
    }
    expect(visits).toBeLessThanOrEqual(2);
  });

  it.each(["{{T|* first\n* second}}", "{|\n|* first\n* second\n|}"])(
    "recognizes block markers after a newline in %s",
    (source) => {
      const lists = descendants(parser.compile(source).syntax).filter(
        (part) => part.type === "list",
      );
      expect(lists.map((part) => part.range[0])).toEqual([source.indexOf("* second")]);
    },
  );

  it("honors configured exclusions on block markers", () => {
    const config = createMediaWikiConfig();
    config.excludes = ["heading", "hr", "list", "table"];
    const source = "== Title ==\n----\n* Item\n: {|\n| cell\n|}";
    const { syntax } = createWikiparser({ config }).compile(source);
    expect(syntax.children.map((part) => part.type)).toEqual(["text"]);
  });
});
