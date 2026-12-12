import { describe, expect, it } from "vitest";
import { flattenNodes, getSourceText } from "@/ast";
import { parse, renderView } from "../helpers/parse";

function rendered(source: string): Element {
  const root = document.createElement("div");
  root.innerHTML = renderView(source);
  return root.querySelector(".wikitext-view")!;
}

describe("page-view include tags (MediaWiki 1.43)", () => {
  it.each([
    ["a<includeonly>hidden</includeonly>b", "ab"],
    ["a<noinclude>visible</noinclude>b", "avisibleb"],
    ["a<onlyinclude>visible</onlyinclude>b", "avisibleb"],
    ["a<noinclude/>b<includeonly/>c<onlyinclude/>d", "abcd"],
    ["a<includeonly>hidden", "a"],
    ["a<noinclude>visible", "avisible"],
    ["a<onlyinclude>visible", "avisible"],
    ["a<includeonly>x<noinclude>y</noinclude>z</includeonly>b", "ab"],
  ])("renders %s as %s", (source, expected) => {
    const root = rendered(source);
    expect(root.textContent).toBe(expected);
    expect(root.querySelectorAll("p")).toHaveLength(1);
    expect(root.querySelector(".wikitext-unknown")).toBeNull();
  });

  it("does not collect headings, categories or references from includeonly", () => {
    const source =
      "a<includeonly>\n== Hidden ==\n[[Category:Hidden]]<ref>hidden</ref>\n</includeonly>b";
    const root = rendered(source);
    expect(root.textContent).toBe("ab");
    expect(root.querySelector("h2, .reference, .catlinks, [role='doc-endnotes']")).toBeNull();
    expect(
      flattenNodes(parse(source).ast).some((node) =>
        ["heading", "category", "reference", "unknown"].includes(node.type),
      ),
    ).toBe(false);
  });

  it("keeps wiki headings and lists inside visible include tags", () => {
    expect(rendered("<noinclude>== H ==</noinclude>").querySelector("h2")?.textContent).toBe("H");
    const root = rendered("<onlyinclude>* first\n* second</onlyinclude>");
    expect([...root.querySelectorAll("li")].map((node) => node.textContent)).toEqual([
      "first",
      "second",
    ]);
    expect(root.querySelector(".wikitext-unknown")).toBeNull();
  });

  it("removes include tags before recognizing list prefixes and indentation", () => {
    const list = rendered("* first\n<includeonly>hidden</includeonly>* second");
    expect(list.querySelectorAll("ul")).toHaveLength(1);
    expect([...list.querySelectorAll("li")].map((node) => node.textContent)).toEqual([
      "first",
      "second",
    ]);
    const pre = rendered("<noinclude> foo</noinclude>");
    expect(pre.querySelector("pre")?.textContent).toBe("foo\n");
    expect(pre.querySelector(".wikitext-unknown")).toBeNull();
  });

  it("keeps blank lines created by removing tags", () => {
    const root = rendered("a\n<includeonly>hidden</includeonly>\nb");
    expect([...root.querySelectorAll("p")].map((node) => node.textContent)).toEqual(["a", "b"]);
  });

  it("applies page semantics inside link labels and table cells", () => {
    expect(rendered("[[Page|a<includeonly>hidden</includeonly>b]]").textContent).toBe("ab");
    const root = rendered("{|\n|a<noinclude>b</noinclude>c<includeonly>hidden</includeonly>\n|}");
    expect(root.querySelector("td")?.textContent?.trim()).toBe("abc");
    expect(root.querySelector(".wikitext-unknown")).toBeNull();
  });

  it("preserves literal include tags inside nowiki and syntaxhighlight", () => {
    expect(rendered("<nowiki><includeonly>visible</includeonly></nowiki>").textContent).toBe(
      "<includeonly>visible</includeonly>",
    );
    expect(
      rendered("<syntaxhighlight><noinclude>visible</noinclude></syntaxhighlight>").textContent,
    ).toBe("<noinclude>visible</noinclude>");
  });

  it("retains syntax and source locations for visible content", () => {
    const source = "<noinclude>visible</noinclude><includeonly>hidden</includeonly>";
    const snapshot = parse(source);
    expect(snapshot.syntax?.children.map((node) => node.type)).toEqual([
      "noinclude",
      "text",
      "noinclude",
      "include",
    ]);
    const text = flattenNodes(snapshot.ast).find((node) => node.type === "text");
    expect(text && getSourceText(snapshot, text)).toBe("visible");
  });
});
