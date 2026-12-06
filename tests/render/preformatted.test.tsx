import { describe, expect, it } from "vitest";
import { flattenNodes, type WikitextNode } from "@/ast";
import { parse, renderView } from "../helpers/parse";

function textContent(html: string): string {
  return html.replace(/<[^>]*>/gu, "");
}

describe("indent preformatted text", () => {
  it("renders a leading-space line as pre", () => {
    const html = renderView(" foo");
    expect(html).toContain('<pre class="wikitext-pre"');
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
    expect(html).toContain('<p class="wikitext-paragraph">foo</p>');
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
    expect(html.match(/<p class="wikitext-paragraph">/gu)).toHaveLength(2);
    expect(html).toContain('<p class="wikitext-paragraph">a</p>');
    expect(html).toContain('<p class="wikitext-paragraph">b</p>');
    expect(renderView(" foo\n\nbar")).not.toContain("<br/>");
    expect(renderView(" foo\n\n")).toContain("<br/>");
  });

  it("ends a list at a preformatted line", () => {
    const html = renderView("* item\n pre?\n* item2");
    expect(html).toContain('<ul class="wikitext-list wikitext-list--ul">');
    expect(html).toContain('<pre class="wikitext-pre"');
    expect(html.match(/<ul /gu)).toHaveLength(2);
    expect(textContent(html)).toContain("pre?\n");
  });

  it("suppresses pre inside blockquote but keeps it inside div", () => {
    const quoted = renderView("<blockquote>\n foo\n</blockquote>");
    expect(quoted).not.toContain("<pre");
    expect(quoted).toContain('<p class="wikitext-paragraph">foo</p>');

    const nested = renderView("<blockquote><div>\n foo\n</div></blockquote>");
    expect(nested).not.toContain("<pre");

    const div = renderView("<div>\n foo\n</div>");
    expect(div).toContain('<pre class="wikitext-pre"');
  });

  it("keeps a line with a block-level HTML tag out of pre", () => {
    expect(renderView(" <div>x</div>")).not.toContain("<pre");
    expect(renderView("<div>a\n b</div>")).not.toContain("<pre");
    expect(renderView("<ul>\n foo\n</ul>")).not.toContain("<pre");
  });

  it("allows pre after a nested div changes an HTML list's block state", () => {
    expect(renderView("<ul>\n<div>x</div>\n foo\n</ul>")).toContain('<pre class="wikitext-pre"');
  });

  it("treats unparsed inline tags like aside as pre content", () => {
    const html = renderView(" <aside>x</aside>");
    expect(html).toContain("<pre");
    expect(html).toContain("&lt;aside");
  });

  it("does not enable pre inside inline-content HTML containers", () => {
    const html = renderView("<p>a\n b\n</p>");
    expect(html).not.toContain("<pre");
    expect(html).not.toContain('<p class="wikitext-paragraph">');
  });

  it("renders pre inside table cells", () => {
    const html = renderView('{| class="wikitable"\n| a\n pre?\n|}');
    expect(html).toContain('<pre class="wikitext-pre"');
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
    expect(afterPre).toContain('<pre class="wikitext-pre"');
    expect(afterPre).toContain("<table");

    const afterList = renderView("* a\n {| \n|b\n|}");
    expect(afterList.match(/<ul /gu)).toHaveLength(1);
    expect(afterList).toContain("<table");
  });

  it("does not preformat the first line of a table cell", () => {
    const html = renderView('{| class="wikitable"\n |a\n pre?\n|}');
    expect(html).toContain('<td class="wikitext-table__cell">a <pre class="wikitext-pre"');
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
