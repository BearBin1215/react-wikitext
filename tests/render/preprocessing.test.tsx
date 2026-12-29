import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { flattenNodes, getSourceText } from "react-wikitext/ast";
import { prepareWikitext, type WikitextRenderSnapshot } from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import { expectStableHydration } from "../helpers/hydration";
import { parse, prepare } from "../helpers/parse";
import { ZH_CONFIG } from "../helpers/configs";

function rendered(input: string | WikitextRenderSnapshot): Element {
  const snapshot = typeof input === "string" ? prepare(input) : input;
  const root = document.createElement("div");
  root.innerHTML = renderToString(<WikitextView snapshot={snapshot} />);
  return root.querySelector(".wikitext-view")!;
}

function prepareConverted(source: string) {
  return prepareWikitext(parse(source, { config: ZH_CONFIG }));
}

describe("language conversion protection", () => {
  it.each([
    ["-{}-", ""],
    ["软-{}-件、-{软件}-、-{R|软件}-", "软件、软件、软件"],
    ["-{ R |a&amp;b|c}-", "a&b|c"],
    ["-{R|&amp;}-", "&"],
    ["-{R|&#59;}-", ";"],
    ["-{外-{R|层}-与-{}-内}-", "外层与内"],
    ["<nowiki>软-{}-件 -{R|软件}-</nowiki>", "软-{}-件 -{R|软件}-"],
  ])("renders %s without a fallback", (source, expected) => {
    const snapshot = prepareConverted(source);
    expect(rendered(snapshot).textContent).toBe(expected);
    expect(snapshot.diagnostics).toEqual([]);
  });

  it("keeps inline formatting across the delimiters and in link labels", () => {
    const root = rendered(
      prepareConverted("''甲-{乙''与[[Page|'''软-{}-件''']]}-[[Other|-{R|字}-]]"),
    );
    expect(root.querySelector("i")?.textContent).toBe("甲乙");
    expect(root.querySelector(".wikitext-link b")?.textContent).toBe("软件");
    expect(root.textContent).toBe("甲乙与软件字");
  });

  it("keeps rule separators and markup as content under the R flag", () => {
    const root = rendered(prepareConverted("-{R|词=>zh-cn:[[Page|简]];zh-tw:''繁'';}-"));
    expect(root.textContent).toBe("词=>zh-cn:简;zh-tw:繁;");
    expect(root.querySelector(".wikitext-link")?.textContent).toBe("简");
    expect(root.querySelector("i")?.textContent).toBe("繁");
  });

  it("preserves empty protected labels and link numbering through hydration", async () => {
    const source =
      "[[Page|-{}-]] [[Page|]] [https://example.org -{R|}-] [https://example.org -{}- ] [https://example.org]";
    const view = <WikitextView snapshot={prepareConverted(source)} />;
    const root = document.createElement("div");
    root.innerHTML = renderToString(view);
    const selector = ".wikitext-link, a";
    expect(Array.from(root.querySelectorAll(selector), (link) => link.textContent)).toEqual([
      "",
      "Page",
      "",
      " ",
      "[1]",
    ]);
    await expectStableHydration(root, view, selector);
  });

  it("removes protection in pre without interpreting links or losing line breaks", () => {
    const root = rendered(
      prepareConverted(
        "<pre>软-{}-件 -{R|[[页面|标签]]}-\n  -{外-{}-层}- &amp; -{zh-cn:简;zh-tw:繁}-</pre>",
      ),
    );
    expect(root.querySelector("pre")?.textContent).toBe(
      "软件 [[页面|标签]]\n  外层 & -{zh-cn:简;zh-tw:繁}-",
    );
  });

  it.each([
    "-{zh-hans:简;zh-hant:繁;}-",
    "-{zh-cn:简}-",
    "-{词=>zh-tw:詞}-",
    "-{A|软件}-",
    "-{H|zh-cn:简;zh-tw:繁}-",
    "-{zh-hans;zh-hant|软件}-",
  ])("preserves the source card for %s", (source) => {
    const snapshot = prepareConverted(source);
    expect(rendered(snapshot).querySelector(".wikitext-unknown__source")?.textContent).toBe(source);
    expect(snapshot.diagnostics).toContainEqual(expect.objectContaining({ code: "UNKNOWN_NODE" }));
  });
});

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
