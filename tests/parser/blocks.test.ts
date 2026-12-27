import { describe, expect, it } from "vitest";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { createWikiparser } from "react-wikitext/parse";
import { createPairs } from "@/parser/scanner/pairs";
import { scanTable } from "@/parser/scanner/tables";
import { syntaxNodes } from "../helpers/syntax";

const parser = createWikiparser();

function trackNowikiVisits(source: string) {
  const config = createMediaWikiConfig();
  const pairs = createPairs({ source, config });
  const anchor = source.indexOf("<nowiki>");
  let visits = 0;
  const context = {
    source,
    config,
    ...pairs,
    close(start: number) {
      if (start === anchor) visits++;
      return pairs.close(start);
    },
    requireNodes() {},
  };
  return { context, getVisits: () => visits };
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

  it.each([
    ["[[A\nB]]", false],
    ["[[A|a\nb]]", false],
    ["[https://e [[A|a\nb]]]", false],
    ["[[A|[https://e [[B|a\nb]] x]]", false],
    ["[[A|a<!--\n-->b]]", true],
    ["[[A|a<nowiki>\n</nowiki>b]]", true],
  ] as const)("checks effective line breaks inside %j before forming a heading", (link, valid) => {
    const first = "== " + link + " ==";
    const next = "== Next ==";
    const source = first + "\n" + next;
    const headings = parser
      .compile(source)
      .syntax.children.filter((part) => part.type === "heading");
    expect(headings.map((part) => source.slice(...part.range))).toEqual(
      valid ? [first, next] : [next],
    );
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
      const tables = syntaxNodes(parser.compile(source).syntax).filter(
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
      const tables = syntaxNodes(parser.compile(source).syntax).filter(
        (part) => part.type === "table",
      );
      expect(tables.map((part) => source.slice(...part.range))).toEqual([outer]);
    },
  );

  it("resumes after an indented nested table without splitting a multiline tag in its tail", () => {
    const inner = "{|\n| <nowiki>\n|}\n</nowiki>\n|}";
    const middle = "{|\n| middle\n <!--x--> ::\t" + inner + " tail <ref>\n|}\n</ref>\n| next\n|}";
    const outer = "{|\n| outer\n__NOTOC__: " + middle + "\n| next\n|}";
    const parts = syntaxNodes(parser.compile(outer).syntax);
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
    const tables = syntaxNodes(parser.compile(source).syntax).filter(
      (part) => part.type === "table",
    );
    expect(tables.map((part) => source.slice(...part.range))).toEqual([
      outer,
      middle,
      inner,
      sibling,
    ]);
  });

  it("does not let an invalid multiline target hide the end of a table", () => {
    const table = "{|\n| [[unfinished\n|}";
    const tail = "\nnext ]]";
    const [body, after] = parser.compile(table + tail).syntax.children;
    expect(body).toMatchObject({ type: "table", range: [0, table.length] });
    expect(after).toMatchObject({ type: "text", props: { data: tail } });
  });

  it.each([
    ["[[A|a\nb]]", 1],
    ["[[A|a<!--\n|}-->b]]", 2],
  ] as const)("only splits cells on the first effective line of %j", (link, count) => {
    const source = "{|\n| " + link + " || next\n|}";
    const parts = syntaxNodes(parser.compile(source).syntax);
    expect(parts.filter((part) => part.type === "td")).toHaveLength(count);
    expect(parts.find((part) => part.type === "link")?.range).toEqual([5, 5 + link.length]);
  });

  it.each([true, false])(
    "scans a long label once across repeated cell dividers (closed=%s)",
    (closed) => {
      const source =
        "{|\n| [[A|a" + " || b".repeat(500) + "<nowiki>||</nowiki>" + (closed ? "]]" : "") + "\n|}";
      const { context, getVisits } = trackNowikiVisits(source);
      const table = scanTable(context, 0, source.length);
      expect(table.children).toHaveLength(504);
      // 行扫描访问一次，只有完整的链接还需校验整段标签。
      expect(getVisits()).toBe(closed ? 2 : 1);
    },
  );

  it.each([true, false])("visits the deepest table body at most twice (closed=%s)", (closed) => {
    const opening = "{|\n|\n";
    const depth = 100;
    const source =
      opening.repeat(depth) + "x<nowiki>\n|}\n</nowiki>" + (closed ? "\n|}".repeat(depth) : "");
    const { context, getVisits } = trackNowikiVisits(source);
    for (let level = 0; level < depth; level++) {
      const end = closed ? source.length - 3 * level : source.length;
      expect(scanTable(context, opening.length * level, end).end).toBe(end);
    }
    expect(getVisits()).toBeLessThanOrEqual(2);
  });

  it.each(["{{T|* first\n* second}}", "{|\n|* first\n* second\n|}"])(
    "recognizes block markers after a newline in %s",
    (source) => {
      const lists = syntaxNodes(parser.compile(source).syntax).filter(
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
