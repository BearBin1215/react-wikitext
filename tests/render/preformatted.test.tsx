import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { flattenNodes, type WikitextNode } from "react-wikitext/ast";
import { prepareWikitext } from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import { expectStableHydration } from "../helpers/hydration";
import { MINIMUM_CONFIG } from "../helpers/configs";
import { parse, prepare, renderedParagraphs, renderView } from "../helpers/parse";

function textContent(html: string): string {
  return html.replace(/<[^>]*>/gu, "");
}

describe("indent preformatted text", () => {
  it("ends and reopens indented text around block extensions", () => {
    const source = " A\n <poem>B</poem>\n C";
    expect(parse(source).ast.children.map((node) => node.type)).toEqual([
      "preformatted",
      "extension",
      "preformatted",
    ]);
    const root = document.createElement("div");
    root.innerHTML = renderView(source);
    expect(
      Array.from(root.querySelectorAll(".wikitext-view > *"), (node) => [
        node.localName,
        node.textContent,
      ]),
    ).toEqual([
      ["pre", "A\n"],
      ["div", "B"],
      ["pre", "C\n"],
    ]);
    expect(renderView(" <nowiki><poem></nowiki>")).toContain("<pre ");
  });

  it("keeps a reference marker in pre, and a populated list outside it", () => {
    const root = document.createElement("div");
    root.innerHTML = renderView("A<ref>n</ref>\n <references/>");
    expect(root.querySelector("pre")).toBeNull();
    expect(
      root.querySelector(".wikitext-view > .mw-references-wrap .reference-text")?.textContent,
    ).toBe("n");
    root.innerHTML = renderView(" <ref>N</ref>");
    expect(root.querySelector("pre > sup.reference")?.textContent).toBe("[1]");
    expect(root.querySelector("pre")?.textContent).toBe("[1]\n");
  });

  it("only keeps the indentation of an empty reference line inside an open pre", () => {
    const root = document.createElement("div");
    for (const source of [
      " <references/>",
      " <references/><!--x-->",
      " <references/><references/>",
    ]) {
      root.innerHTML = renderView(source);
      expect(root.querySelector(".wikitext-view")?.childNodes, source).toHaveLength(0);
    }
    for (const line of [" <references/>", "<references/> <references/>"]) {
      root.innerHTML = renderView(" A\n" + line + "\n B");
      expect(Array.from(root.querySelectorAll("pre"), (pre) => pre.textContent)).toEqual([
        "A\n\nB\n",
      ]);
    }
  });

  it("splits an open pre only at the list that consumes the matching notes", async () => {
    const source = ' A<ref>x</ref>\n <references group="g"/>\n <references/>\n <references/>\n B';
    const view = <WikitextView snapshot={prepare(source)} />;
    const root = document.createElement("div");
    root.innerHTML = renderToString(view);
    expect(
      Array.from(root.querySelectorAll(".wikitext-view > *"), (node) => node.localName),
    ).toEqual(["pre", "div", "pre"]);
    expect(Array.from(root.querySelectorAll("pre"), (pre) => pre.textContent)).toEqual([
      "A[1]\n\n",
      "B\n",
    ]);
    await expectStableHydration(root, view, "pre, sup.reference, ol.references");
  });

  it.each([
    ["<references/>", "div.mw-references-wrap"],
    ['<references responsive="0"/>', "ol.references"],
  ])("splits an indented line around a populated %s", (list, selector) => {
    const root = document.createElement("div");
    root.innerHTML = renderView(` A<ref>x</ref>${list}B`);
    expect(root.querySelector("pre")).toBeNull();
    expect(root.querySelector(`.wikitext-view > ${selector}`)).not.toBeNull();
    expect(Array.from(root.querySelectorAll(".wikitext-view > p"), (p) => p.textContent)).toEqual([
      "A[1]",
      "B",
    ]);
    root.innerHTML = renderView(` A${list}B`);
    expect(root.querySelector("pre")?.textContent).toBe("AB\n");
  });

  it("counts blank indentation after a populated reference list before reopening pre", () => {
    const root = document.createElement("div");
    root.innerHTML = renderView(" A<ref>x</ref>\n <references/>\n \n <references/>\n B");
    expect(root.querySelector(".mw-references-wrap + p > br")).not.toBeNull();
    expect(root.querySelector("p + pre")?.textContent).toBe("B\n");
  });

  it("counts trailing indented blanks together with ordinary blank lines after a list", () => {
    const prefix = " A<ref>x</ref>\n <references/>\n";
    expect(renderedParagraphs(prefix + " \n\nB")).toEqual(["<br/>B"]);
    expect(renderedParagraphs(prefix + "  <references/>\n\nB")).toEqual(["<br/>B"]);
    expect(renderedParagraphs(prefix + " \n \nB")).toEqual(["<br/>B"]);
    expect(renderedParagraphs(prefix + " \n \n\nB")).toEqual(["<br/>", "B"]);
    expect(renderedParagraphs(prefix + "   \n")).toEqual(["<br/>"]);
    expect(renderedParagraphs(" A\n <references/>\n \n\nB")).toEqual(["B"]);
  });

  it.each([
    ["<nowiki> </nowiki>", " \n"],
    ["&#32;", " \n"],
    ["&#10;", "\n"],
    ["&#10;&#10;A<b>B</b>", "\nAB\n"],
    ["<nowiki>\n</nowiki>", "\n"],
    ["<nowiki>\na</nowiki>", "a\n"],
    ["<nowiki>\n\nA</nowiki><b>B</b>", "\nAB\n"],
    ["<nowiki>\n</nowiki><nowiki>\n</nowiki>B", "\nB\n"],
  ])("preserves content whitespace in %s when reopening pre", async (markup, expected) => {
    const source = " A<ref>x</ref>\n <references/>\n " + markup;
    const view = <WikitextView snapshot={prepare(source)} />;
    const root = document.createElement("div");
    root.innerHTML = renderToString(view);
    expect(root.querySelector(".mw-references-wrap + pre")?.textContent).toBe(expected);
    await expectStableHydration(root, view, "pre");
  });

  it("renders a leading-space line as pre", () => {
    const html = renderView(" foo");
    expect(html).toContain("<pre ");
    expect(textContent(html)).toContain("foo\n");
  });

  it("merges consecutive pre lines and keeps their newlines", () => {
    const html = renderView(" foo\n bar");
    expect(html.match(/<pre /gu)).toHaveLength(1);
    expect(textContent(html)).toContain("foo\nbar\n");
  });

  it("removes exactly one leading space and keeps other whitespace", () => {
    expect(textContent(renderView("   three spaces"))).toContain("  three spaces\n");
    expect(textContent(renderView(" foo  \n bar  "))).toContain("foo  \nbar  \n");
  });

  it("does not treat tabs as preformatted", () => {
    const html = renderView("\tfoo");
    expect(html).not.toContain("<pre");
    expect(html).toContain("<p>foo</p>");
  });

  it("separates pre blocks by blank lines but not by whitespace-only lines", () => {
    expect(renderView(" foo\n\n bar").match(/<pre /gu)).toHaveLength(2);
    expect(textContent(renderView(" foo\n \n bar"))).toContain("foo\n\nbar\n");
    expect(renderView(" foo\n\t\n bar").match(/<pre /gu)).toHaveLength(2);
  });

  it("keeps inline markup parsed inside pre", () => {
    const html = renderView(" '''bold''' [[A|label]]");
    expect(html).toContain("<pre");
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain('title="A"');
    expect(html).toContain(">label</span>");
  });

  it("applies the blank-line rules around pre blocks", () => {
    const html = renderView("a\n foo\nb");
    expect(html.match(/<p>/gu)).toHaveLength(2);
    expect(html).toContain("<p>a</p>");
    expect(html).toContain("<p>b</p>");
    expect(renderView(" foo\n\nbar")).not.toContain("<br/>");
    expect(renderView(" foo\n\n")).toContain("<br/>");
  });

  it("ends a list at a preformatted line", () => {
    const html = renderView("* item\n pre?\n* item2");
    expect(html).toContain("<ul>");
    expect(html).toContain("<pre ");
    expect(html.match(/<ul\b/gu)).toHaveLength(2);
    expect(textContent(html)).toContain("pre?\n");
  });

  it("suppresses pre inside blockquote but keeps it inside div", () => {
    const quoted = renderView("<blockquote>\n foo\n</blockquote>");
    expect(quoted).not.toContain("<pre");
    expect(quoted).toContain("<p>foo\n</p>");

    const nested = renderView("<blockquote><div>\n foo\n</div></blockquote>");
    expect(nested).not.toContain("<pre");
    expect(nested).toContain("<p>foo\n</p>");

    const div = renderView("<div>\n foo\n</div>");
    expect(div).toContain("<pre ");
  });

  it("keeps a line with a block-level HTML tag out of pre", () => {
    expect(renderView(" <div>x</div>")).not.toContain("<pre");
    expect(renderView("<div>a\n b</div>")).not.toContain("<pre");
    expect(renderView("<ul>\n foo\n</ul>")).not.toContain("<pre");
  });

  it("allows pre after a nested div changes an HTML list's block state", () => {
    expect(renderView("<ul>\n<div>x</div>\n foo\n</ul>")).toContain("<pre ");
  });

  it("treats unparsed inline tags like aside as pre content", () => {
    const html = renderView(" <aside>x</aside>");
    expect(html).toContain("<pre");
    expect(html).toContain("&lt;aside");
  });

  it("does not enable pre inside inline-content HTML containers", () => {
    const html = renderView("<p>a\n b\n</p>");
    expect(html).not.toContain("<pre");
    expect(html).not.toContain("<p>");
  });

  it("renders pre inside table cells", () => {
    const html = renderView('{| class="wikitable"\n| a\n pre?\n|}');
    expect(html).toContain("<pre ");
    expect(textContent(html)).toContain("pre?\n");
  });

  it("renders an indented table start instead of pre", () => {
    const html = renderView(" {| \n|a\n|}");
    expect(html).not.toContain("<pre");
    expect(html).toContain("<table");
  });

  it("ends pre and lists at an indented table start", () => {
    const afterText = renderView("a\n {| \n|b\n|}");
    expect(afterText).not.toContain("<pre");
    expect(afterText).toContain("<table");

    const afterPre = renderView(" foo\n {| \n|b\n|}");
    expect(afterPre).toContain("<pre ");
    expect(afterPre).toContain("<table");

    const afterList = renderView("* a\n {| \n|b\n|}");
    expect(afterList.match(/<ul\b/gu)).toHaveLength(1);
    expect(afterList).toContain("<table");
  });

  it("does not preformat the first line of a table cell", () => {
    const html = renderView('{| class="wikitable"\n |a\n pre?\n|}');
    expect(html).toContain("<td>a <pre ");
    expect(html.match(/<pre /gu)).toHaveLength(1);
    expect(textContent(html)).toContain("pre?\n");

    const single = renderView("{| \n |a\n|}");
    expect(single).not.toContain("<pre");
  });

  it("strips comments before deciding on preformatted text", () => {
    expect(textContent(renderView("<!-- c --> foo"))).toContain("foo\n");
    expect(textContent(renderView(" <!-- c --> foo"))).toContain(" foo\n");
    expect(textContent(renderView(" foo\n<!--c-->\n bar"))).toContain("foo\nbar\n");
    expect(textContent(renderView(" foo\n\t<!--c-->\n bar"))).toContain("foo\nbar\n");
  });

  it.each([
    ["<!--a\nb--> X", "X\n"],
    [" A\n<!--x\ny-->\n B", "A\nB\n"],
    [" A\n<!--x\ny--> X\n B", "A\nX\nB\n"],
  ])("preserves indentation around multiline comments in %j", (source, expected) => {
    const root = document.createElement("div");
    root.innerHTML = renderView(source);
    expect(Array.from(root.querySelectorAll("pre"), (pre) => pre.textContent)).toEqual([expected]);
  });

  it("uses the first space after an empty reference list for indentation", () => {
    const root = document.createElement("div");
    root.innerHTML = renderView(" A\n<references/>  X\n B");
    expect(Array.from(root.querySelectorAll("pre"), (pre) => pre.textContent)).toEqual([
      "A\n X\nB\n",
    ]);
    root.innerHTML = renderView("A<ref>note</ref>\n<references/> X\nB");
    expect(root.querySelector("pre")).toBeNull();
    expect(root.querySelector(".mw-references-wrap + p")?.textContent).toBe("X");
  });

  it("produces a preformatted semantic node with source ranges", () => {
    const document = parse(" foo\n bar");
    const pre = document.ast.children[0];
    expect(pre?.type).toBe("preformatted");
    if (pre?.type !== "preformatted") {
      throw new Error("expected a preformatted node");
    }
    expect([pre.origin?.start, pre.origin?.end]).toEqual([0, 9]);
    const texts = flattenNodes(document.ast).filter(
      (node): node is Extract<WikitextNode, { type: "text" }> => node.type === "text",
    );
    expect(texts.map((node) => node.value)).toEqual(["foo", "\n", "bar", "\n"]);
    expect(texts[0]?.origin && [texts[0].origin.start, texts[0].origin.end]).toEqual([1, 4]);
    expect(texts[1]?.origin).toBeUndefined();
    expect(texts[2]?.origin && [texts[2].origin.start, texts[2].origin.end]).toEqual([6, 9]);
  });
});

describe("explicit preformatted text", () => {
  it("preserves the raw extension content in the semantic tree", () => {
    const raw = "\n\n  x\n";
    expect(parse("<pre>" + raw + "</pre>").ast.children[0]).toMatchObject({
      type: "extension",
      raw,
    });
  });

  describe.each([
    ["extension", undefined],
    ["htmlElement", MINIMUM_CONFIG],
  ] as const)("%s", (type, config) => {
    it.each([
      ["\na", "a"],
      ["\n\na\n", "\na\n"],
      ["\r\na", "a"],
      ["\r\n\r\na\r\n", "\na\n"],
      [" \n  a\n", " \n  a\n"],
      ["\n  a\n\n", "  a\n\n"],
      ["\n", ""],
      ["\n&#10;A", "A"],
      ["\n&#0010;A", "A"],
      ["\n&#x0a;A", "A"],
      ["\n&NewLine;A", "A"],
      ["\n\n&#10;A", "\n\nA"],
      ["&#10;\nA", "\nA"],
    ])("preserves the expected whitespace in %j on mount and hydration", async (raw, expected) => {
      const parsed = parse('<pre class="x">' + raw + "</pre>", { config });
      expect(parsed.ast.children[0]?.type).toBe(type);
      const view = <WikitextView snapshot={prepareWikitext(parsed)} />;
      const mounted = render(view);
      expect(mounted.container.querySelector("pre")?.textContent).toBe(expected);
      mounted.unmount();
      const container = document.createElement("div");
      container.innerHTML = renderToString(view);
      expect(container.querySelector("pre")?.textContent).toBe(expected);
      await expectStableHydration(container, view, "pre");
    });
  });
});
