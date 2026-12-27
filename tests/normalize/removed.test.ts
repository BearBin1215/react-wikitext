import { describe, expect, it } from "vitest";
import { categoryRemovedRanges, visibleSpans } from "@/parser/normalize/removed";
import { createWikiparser } from "react-wikitext/parse";

const parser = createWikiparser();

function removed(source: string) {
  const { syntax } = parser.compile(source);
  return categoryRemovedRanges(source, syntax.children);
}

describe("category removed ranges", () => {
  it.each([
    "\n\t",
    "<!-- hidden --> ",
    " \n<!-- hidden --> \n",
    "",
    "<includeonly>hidden</includeonly> ",
  ])(
    "keeps the first newline across transparent nodes %j and preserves the following line",
    (between) => {
      const source = "a\n  [[Category:A]]" + between + "[[Category:B]]\nb";
      const ranges = removed(source);
      expect(ranges).toEqual([{ start: 1, end: source.lastIndexOf("\n") }]);
      expect(
        visibleSpans(0, source.length, ranges).map(([start, end]) => source.slice(start, end)),
      ).toEqual(["a", "\nb"]);
    },
  );

  it.each([
    ["x   ", ""],
    ["[[X]] ", ""],
    ["x ", "\n\t"],
    ["\n x ", "\n "],
    ["\n x<!-- comment -->  ", ""],
  ])("keeps %j and removes %j before the second category", (kept, stripped) => {
    const left = "a\n [[Category:A]]";
    const source = left + kept + stripped + "[[Category:B]]";
    expect(removed(source)).toEqual([
      { start: 1, end: left.length },
      { start: left.length + kept.length, end: source.length },
    ]);
  });

  it("keeps horizontal whitespace between categories without a preceding newline", () => {
    const source = "[[Category:A]]  [[Category:B]]";
    expect(removed(source)).toEqual([
      { start: 0, end: source.indexOf(" ") },
      { start: source.lastIndexOf("[["), end: source.length },
    ]);
  });

  it("reads a bounded number of nodes per category in a long transparent run", () => {
    const source = "x" + "\n<!-- c --> [[Category:X]]".repeat(1_000);
    const nodes = parser.compile(source).syntax.children;
    let visits = 0;
    const counted = new Proxy(nodes, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/u.test(key)) visits++;
        return Reflect.get(target, key, receiver);
      },
    });
    expect(categoryRemovedRanges(source, counted)).toEqual([{ start: 1, end: source.length }]);
    expect(visits).toBeLessThanOrEqual(3 * nodes.length);
  });
});
