import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  prepareWikitext,
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";
import { WikitextFragment, WikitextView } from "react-wikitext/view";
import { restoreWikitextSnapshot, serializeWikitextSnapshot } from "react-wikitext/ast";
import { ZH_CONFIG } from "../helpers/configs";
import { parse, renderedParagraphs, renderViewWithConfig } from "../helpers/parse";
import { expectStableHydration } from "../helpers/hydration";
import { render as mount } from "@testing-library/react";

function render(
  source: string,
  props: Parameters<typeof renderViewWithConfig>[2] = {},
  prepareOptions: Parameters<typeof renderViewWithConfig>[3] = {},
): string {
  return renderViewWithConfig(source, ZH_CONFIG, props, prepareOptions);
}

function nestedLinkView(source: string) {
  const snapshot = prepareWikitext(parse(source, { config: ZH_CONFIG }), {
    resolveLink: ({ kind, target }) =>
      kind === "internal" ? { href: `/wiki/${target}` } : undefined,
  });
  const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
  return <WikitextView snapshot={restored} idPrefix="test-" />;
}

function listPart(html: string): string {
  const index = html.indexOf('class="mw-references-wrap');
  return index === -1 ? "" : html.slice(index);
}

function textOf(html: string): string {
  return new JSDOM(html).window.document.body.textContent ?? "";
}

describe("references", () => {
  it.each(['<ref name="later"/>', '<ref name="later"> \n\t </ref>'])(
    "fills a named ref from a later inline definition after %j",
    (firstUse) => {
      const source = firstUse + "<ref>other</ref><ref name=\"later\">''source''</ref>";
      const parsed = parse(source, { config: ZH_CONFIG });
      const prepared = prepareWikitext(parsed);
      expect(prepared.diagnostics).toEqual([]);

      const html = renderToStaticMarkup(<WikitextView snapshot={prepared} idPrefix="refs-" />);
      const root = document.createElement("div");
      root.innerHTML = html;
      expect(
        Array.from(root.querySelectorAll(".reference-text"), (node) => node.textContent),
      ).toEqual(["source", "other"]);
      const note = root.querySelector("#refs-cite_note-later-1");
      expect(note?.querySelector("i")?.textContent).toBe("source");
      const markers = root.querySelectorAll('sup:has(a[href="#refs-cite_note-later-1"])');
      expect(Array.from(markers, (node) => [node.id, node.getAttribute("title")])).toEqual([
        ["refs-cite_ref-later_1-0", "''source''"],
        ["refs-cite_ref-later_1-1", "''source''"],
      ]);
      expect(
        Array.from(note?.querySelectorAll(".mw-cite-backlink a") ?? [], (link) =>
          link.getAttribute("href"),
        ),
      ).toEqual(["#refs-cite_ref-later_1-0", "#refs-cite_ref-later_1-1"]);
    },
  );

  it("uses list definitions for prior named refs in the list's group", () => {
    const source = [
      'g<ref name="a" group="g"/> h<ref name="a" group="h"/>',
      '<references group="g">',
      '<ref name="a">group g [[Link|source]]</ref>',
      '<ref name="unused">unused</ref>',
      '<ref name="a" group="h">wrong group</ref>',
      "</references>",
      '<references group="h"><ref name="a" group="h">group h source</ref></references>',
    ].join("\n");
    const parsed = parse(source, { config: ZH_CONFIG, retainSyntax: false });
    const prepared = prepareWikitext(parsed, { resolveLink: () => ({ href: "/wiki/Link" }) });
    expect(prepared.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "REFERENCE_INVALID_DEFINITION",
      "REFERENCE_INVALID_DEFINITION",
    ]);

    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    const html = renderToStaticMarkup(<WikitextView snapshot={restored} />);
    const root = document.createElement("div");
    root.innerHTML = html;
    expect([...root.querySelectorAll(".reference-text")].map((node) => node.textContent)).toEqual([
      "group g source",
      "group h source",
    ]);
    expect(root.querySelector(".reference-text a")?.getAttribute("href")).toBe("/wiki/Link");
    expect(root.querySelectorAll("sup.reference")).toHaveLength(2);
    expect(root.querySelectorAll(".mw-cite-backlink a")).toHaveLength(2);
  });

  it.each([
    ["[https://example.org a<ref>n</ref>]", "https://example.org/"],
    ["[[X|a<ref>n</ref>]]", "/wiki/X"],
  ])("preserves independent footnote links and backlinks in %s", async (source, href) => {
    const view = nestedLinkView(`${source}\n<references/>`);
    const { container, unmount } = mount(view);
    const links = container.querySelectorAll("p a");
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe(href);
    expect(links[0]?.textContent).toBe("a");
    const sup = container.querySelector("p > sup.reference");
    const note = container.querySelector("ol.references > li");
    expect(note?.id).toBe("test-cite_note-1");
    expect(sup?.querySelector(":scope > a")).toBe(links[1]);
    expect(links[1]?.getAttribute("href")).toBe("#" + note?.id);
    expect(links[1]?.textContent).toBe("[1]");
    expect(note?.querySelector(".mw-cite-backlink a")?.getAttribute("href")).toBe("#" + sup?.id);
    unmount();
    const server = document.createElement("div");
    server.innerHTML = renderToString(view);
    await expectStableHydration(server, view, "a, sup.reference, ol.references > li");
  });

  it.each([
    ["a [[X|label]] b", "a ", " b"],
    ["[[X|label]]", "", null],
    ["''a [[X|label]] b''", "a ", " b"],
  ])("ends an outer link at the inner link in %s", async (label, before, after) => {
    const view = nestedLinkView(`[https://example.org ${label}]`);
    const { container, unmount } = mount(view);
    const links = container.querySelectorAll("p a");
    expect(container.querySelector("a a")).toBeNull();
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe("https://example.org/");
    expect(links[0]?.textContent).toBe(before);
    expect(links[1]?.getAttribute("href")).toBe("/wiki/X");
    expect(links[1]?.textContent).toBe("label");
    expect(links[1]?.nextSibling?.textContent ?? null).toBe(after);
    if (label.startsWith("''")) {
      expect(links[0]?.querySelector("i")?.textContent).toBe(before);
      expect(links[1]?.closest("i")?.textContent).toBe("label b");
    }
    unmount();
    const server = document.createElement("div");
    server.innerHTML = renderToString(view);
    await expectStableHydration(server, view, "p a");
  });

  it("numbers refs in document order and renders their content at the end", () => {
    const html = render(
      "a<ref>first [[L]]</ref>b<ref>second {{T}}</ref>",
      {},
      { resolveLink: () => ({ href: "/wiki/L" }) },
    );
    const list = listPart(html);
    expect(html).toContain('aria-label="Reference [1]"');
    expect(html).toContain('href="#cite_note-1"');
    expect(html).toContain('href="#cite_note-2"');
    expect(html).toContain('title="first [[L]]"');
    expect(textOf(html)).toContain("[1]");
    expect(textOf(html)).toContain("[2]");
    expect(html).toContain('aria-label="Reference [1]"');
    expect(html).toContain('aria-label="Reference [2]"');
    expect(list).toContain('id="cite_note-1"');
    expect(list).toContain('id="cite_note-2"');
    expect(list).toContain('class="references"');
    expect(html).toContain('id="cite_ref-1"');
    expect(html).toContain('class="reference"');
    expect(list).toContain('role="doc-endnotes"');
    expect(list).toContain('class="mw-references-wrap"');
    expect(list).toContain('class="mw-cite-backlink"');
    expect(list).toContain('class="reference-text"');
    expect(list.indexOf("first")).toBeLessThan(list.indexOf("second"));
    expect(list).toContain('href="/wiki/L"');
    expect(list).toContain("Template not expanded: T");
    expect(html.indexOf('class="mw-references-wrap')).toBeGreaterThan(html.indexOf("second"));
  });

  it("reuses named refs and renders groups separately", () => {
    const html = render(
      '<ref name="a">x</ref><ref name="a"/><ref name="a">y</ref><ref group="g">z</ref>',
    );
    const dom = new JSDOM(html);
    expect(html.match(/class="references"/gu)).toHaveLength(2);
    expect(dom.window.document.querySelectorAll("[role='doc-endnotes']")).toHaveLength(2);
    expect(html).not.toContain("data-wikitext-references");
    expect(textOf(html)).toContain("[1]");
    expect(textOf(html)).toContain("[g 1]");
    expect(html.match(/href="#cite_note-a-1"/gu)).toHaveLength(3);
    expect(html).toContain('href="#cite_note-2"');
    expect(html).toContain('id="cite_note-a-1"');
    expect(html).toContain('id="cite_ref-a_1-0"');
    expect(html).toContain('id="cite_ref-a_1-1"');
    expect(html).toContain('aria-label="Reference [g 1]"');
    expect(html).not.toContain(">y<");
  });

  it("omits the reference list when there are no refs", () => {
    const html = render("<references/>");
    expect(html).not.toContain("wikitext-references");
    expect(html).not.toContain("Unsupported node");
  });

  it("numbers missing named refs and shows an error with a backlink", () => {
    const html = render('<ref name="empty"/>');
    expect(textOf(html)).toContain("[1]");
    expect(listPart(html)).toContain('id="cite_note-empty-1"');
    expect(listPart(html)).toContain('role="doc-backlink"');
    expect(listPart(html)).toContain('aria-label="↑ Reference 1"');
    expect(listPart(html)).toContain('class="mw-cite-backlink"');
    expect(listPart(html)).toContain("mw-ext-cite-error");
    expect(textOf(html)).toContain('No text was provided for reference "empty".');
  });

  it("passes the number to a custom reference component", () => {
    const html = render('<ref name="r">note</ref>', {
      semanticComponents: {
        reference: ({ node, number }) => <span data-reference={node.name} data-number={number} />,
      },
    });
    expect(html).toContain('data-reference="r"');
    expect(html).toContain('data-number="1"');
    expect(html).toContain('id="cite_note-r-1"');
  });

  it("uses labels for the accessible link name", () => {
    const html = render("<ref>x</ref>", {}, { labels: { reference: "引用" } });
    expect(html).toContain('aria-label="引用 [1]"');
  });

  it("maps note ids and links through the instance prefix", () => {
    const html = render("<ref>x</ref>", { idPrefix: "inst-" }, { headingIdStrategy: "instance" });
    expect(html).toContain('href="#inst-cite_note-1"');
    expect(html).toContain('id="inst-cite_note-1"');
  });

  it("renders block content inside reference notes", () => {
    const html = render("<ref>\n* a\n* b\n</ref>");
    const list = listPart(html);
    const container = document.createElement("div");
    container.innerHTML = list;
    expect(container.querySelectorAll(".reference-text > ul > li")).toHaveLength(2);
    expect(html).not.toContain("Unsupported node");
  });

  it("adds the MediaWiki responsive columns class above ten entries", () => {
    const source = Array.from({ length: 11 }, (_, index) => `<ref>n${index}</ref>`).join("");
    const html = render(`a${source}`);
    expect(html).toContain("mw-references-columns");
    expect(html.match(/class="reference-text"/gu)).toHaveLength(11);
  });

  it("keeps distinct note ids across groups", () => {
    const html = render('<ref group="来源">a</ref><ref group="资料">b</ref>');
    const ids = [...html.matchAll(/id="(cite_note-[^"]+)"/gu)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(2);
  });

  it("ignores classes from source HTML when identifying reference structures", () => {
    const html = render('a<ref>x</ref>\n<ol class="references"><li>fake</li></ol>');
    expect(html.match(/id="cite_note-1"/gu)).toHaveLength(1);
  });

  it("keeps inline references markers out of paragraphs", () => {
    const html = render("a<ref>x</ref> b<references/> c");
    expect(html).not.toMatch(/<p[^>]*><div/u);
    expect(html).toContain("mw-references-wrap");
  });

  it("places the reference list at the references marker", () => {
    const html = render(
      "a<ref>x</ref>\n<references/>\nb<ref>y</ref>\n<references>ignored</references>",
    );
    const root = document.createElement("div");
    root.innerHTML = html;
    const view = root.querySelector(".wikitext-view");
    expect(Array.from(view?.children ?? [], (node) => node.tagName)).toEqual([
      "P",
      "DIV",
      "P",
      "DIV",
    ]);
    expect(
      Array.from(root.querySelectorAll(".reference-text"), (node) => node.textContent),
    ).toEqual(["x", "y"]);
    expect(root.textContent).not.toContain("ignored");
  });

  it("resets names and numbers per batch while preserving anchors through restore", () => {
    const source =
      '<ref name="x">first</ref><ref name="x"/><references/>' +
      '<ref name="x">second</ref><ref name="x"/><references responsive="0"/>';
    const prepared = prepareWikitext(parse(source, { config: ZH_CONFIG }));
    expect(prepared.diagnostics).toEqual([]);
    const html = renderToStaticMarkup(<WikitextView snapshot={prepared} idPrefix="refs-" />);
    const root = new JSDOM(html).window.document;
    expect(
      [...root.querySelectorAll("sup.reference")].map((node) => [node.id, node.textContent]),
    ).toEqual([
      ["refs-cite_ref-x_1-0", "[1]"],
      ["refs-cite_ref-x_1-1", "[1]"],
      ["refs-cite_ref-x_2-0", "[1]"],
      ["refs-cite_ref-x_2-1", "[1]"],
    ]);
    expect([...root.querySelectorAll("ol.references > li")].map((node) => node.id)).toEqual([
      "refs-cite_note-x-1",
      "refs-cite_note-x-2",
    ]);
    expect(
      [...root.querySelectorAll(".mw-cite-backlink a")].map((node) => node.getAttribute("href")),
    ).toEqual([
      "#refs-cite_ref-x_1-0",
      "#refs-cite_ref-x_1-1",
      "#refs-cite_ref-x_2-0",
      "#refs-cite_ref-x_2-1",
    ]);
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    expect(renderToStaticMarkup(<WikitextView snapshot={restored} idPrefix="refs-" />)).toBe(html);
    const restoredAgain = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(restored));
    expect(renderToStaticMarkup(<WikitextView snapshot={restoredAgain} idPrefix="refs-" />)).toBe(
      html,
    );
  });

  it("keeps each repeated marker's own semantic node for custom components", () => {
    const seen: string[] = [];
    render('<ref name="x">note</ref><ref name="x"/><references/>', {
      semanticComponents: {
        reference: ({ node, number }) => {
          seen.push(node.id);
          return <sup data-name={node.name} data-number={number} />;
        },
      },
    });
    expect(seen).toHaveLength(2);
    expect(new Set(seen).size).toBe(2);
  });

  it("does not diagnose identical definitions, but shows conflicting content once", () => {
    const parsed = parse('<ref name="x">same</ref><ref name="x">same</ref><references/>');
    expect(prepareWikitext(parsed).diagnostics).toEqual([]);
    const root = new JSDOM(
      render(
        '<ref name="x">first</ref><ref name="x">second</ref><ref name="x">third</ref><references/>',
      ),
    ).window.document;
    expect(root.querySelectorAll(".mw-ext-cite-error")).toHaveLength(1);
    expect(root.querySelector(".reference-text")?.textContent).toContain("first");
    expect(root.querySelector(".reference-text")?.textContent).not.toContain("second");
    expect(root.querySelectorAll("sup.reference")).toHaveLength(3);
  });

  it("does not let a later batch fill an earlier missing definition", () => {
    const root = new JSDOM(
      render('<ref name="x"/><references/><ref name="x">later</ref><references/>'),
    ).window.document;
    expect(root.querySelectorAll("[role='doc-endnotes']")).toHaveLength(2);
    expect(root.querySelector("#cite_note-x-1 .mw-ext-cite-error")).not.toBeNull();
    expect(root.querySelector("#cite_note-x-2 .reference-text")?.textContent).toBe("later");
  });

  it.each([
    "<ref/>",
    "<ref></ref>",
    "<ref> \n </ref>",
    '<ref name="123">invalid</ref>',
    '<ref foo="x">invalid</ref>',
    '<ref dir="invalid">invalid</ref>',
  ])("does not allocate a number to invalid inline reference %j", (invalid) => {
    const root = new JSDOM(render(invalid + "<ref>valid</ref><references/>")).window.document;
    expect(root.querySelectorAll(".mw-ext-cite-error")).toHaveLength(1);
    expect([...root.querySelectorAll("sup.reference")].map((node) => node.id)).toEqual([
      "cite_ref-1",
    ]);
    expect(root.querySelector(".reference-text")?.textContent).toBe("valid");
  });

  it("validates list definitions even without any preceding refs", () => {
    const prepared = prepareWikitext(
      parse(
        '<references><ref name="unused">unused</ref><ref>unnamed</ref><ref name="empty"/></references>',
      ),
    );
    expect(prepared.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "REFERENCE_INVALID_DEFINITION",
      "REFERENCE_INVALID_DEFINITION",
      "REFERENCE_INVALID_DEFINITION",
    ]);
    const html = renderToStaticMarkup(<WikitextView snapshot={prepared} />);
    expect(new JSDOM(html).window.document.querySelectorAll(".mw-ext-cite-error")).toHaveLength(3);
  });

  it("rejects invalid list parameters without consuming the pending group", () => {
    const root = new JSDOM(
      render('<ref name="x">note</ref><references name="bad"/><ref name="x"/><references/>'),
    ).window.document;
    expect(root.querySelectorAll(".mw-ext-cite-error")).toHaveLength(1);
    expect(root.querySelectorAll("[role='doc-endnotes']")).toHaveLength(1);
    expect(root.querySelectorAll(".mw-cite-backlink a")).toHaveLength(2);
  });

  it.each(["", ' responsive="0"', ' responsive="false"'])(
    "honors responsive mode and direction for %j",
    (responsive) => {
      const refs = Array.from(
        { length: 11 },
        (_, index) => '<ref dir="RTL">note' + index + "</ref>",
      ).join("");
      const root = new JSDOM(render(refs + "<references" + responsive + "/>")).window.document;
      expect(root.querySelector(".mw-references-columns") !== null).toBe(
        !responsive.includes('"0"'),
      );
      expect(root.querySelectorAll(".mw-cite-dir-rtl")).toHaveLength(11);
      expect(root.querySelector(".mw-references-wrap") !== null).toBe(!responsive.includes('"0"'));
      expect(root.querySelector('[role="doc-endnotes"]')).not.toBeNull();
    },
  );

  it("continues a named reference without another marker or number", () => {
    const root = new JSDOM(
      render('<ref name="x">first</ref><ref follow="x">second</ref><ref>other</ref><references/>'),
    ).window.document;
    expect(root.querySelectorAll("sup.reference")).toHaveLength(2);
    expect(root.querySelector("#cite_note-x-1 .reference-text")?.textContent).toBe("first second");
    expect(root.querySelector("#cite_ref-2")?.textContent).toBe("[2]");
  });

  it("compares later definitions against the note including follow text", () => {
    const prepared = prepareWikitext(
      parse(
        '<ref name="x">first</ref><ref follow="x">second</ref><ref name="x">first</ref><references/>',
      ),
    );
    expect(prepared.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "REFERENCE_DUPLICATE_DEFINITION",
    ]);
  });

  it("keeps unmatched follow text unnumbered and restores its anchor", () => {
    const prepared = prepareWikitext(
      parse('<ref follow="x">extra</ref><ref name="x">base</ref><references/>'),
    );
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    const root = new JSDOM(
      renderToStaticMarkup(<WikitextView snapshot={restored} idPrefix="test-" />),
    ).window.document;
    expect(root.querySelector("#test-cite_note-x")?.textContent).toBe("extra");
    expect(root.querySelector("#test-cite_ref-x_2-0")?.textContent).toBe("[1]");
    expect(root.querySelector("#test-cite_note-x-2")?.getAttribute("value")).toBe("1");
    expect(root.querySelector("ol.references > p")).toBeNull();
  });

  it("retains source spelling when detecting conflicting definitions", () => {
    const prepared = prepareWikitext(
      parse('<ref name="x">&amp;</ref><ref name="x">&#38;</ref><references/>', {
        retainSyntax: false,
      }),
    );
    expect(prepared.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "REFERENCE_DUPLICATE_DEFINITION",
    ]);
  });

  it("rejects nested ref tags while allowing literal examples in nowiki", () => {
    const root = new JSDOM(render("a<ref>outer<ref>inner</ref>end</ref><references/>")).window
      .document;
    expect(root.querySelectorAll(".mw-ext-cite-error")).toHaveLength(1);
    expect(root.querySelectorAll("sup.reference")).toHaveLength(0);
    const literal = new JSDOM(render("<ref><nowiki><ref/></nowiki></ref><references/>")).window
      .document;
    expect(literal.querySelector(".mw-ext-cite-error")).toBeNull();
    expect(literal.querySelector(".reference-text")?.textContent).toBe("<ref/>");
  });

  it("keeps anchors distinct for names with the same normalized spelling", () => {
    const root = new JSDOM(render('<ref name="x__ y">A</ref><ref name="x_ y">B</ref><references/>'))
      .window.document;
    expect([...root.querySelectorAll("ol.references > li")].map((node) => node.id)).toEqual([
      "cite_note-x_y-1",
      "cite_note-x_y-2",
    ]);
    expect(
      [...root.querySelectorAll("sup.reference a")].map((node) => node.getAttribute("href")),
    ).toEqual(["#cite_note-x_y-1", "#cite_note-x_y-2"]);
  });

  it("removes an empty inline list without splitting the surrounding paragraph", () => {
    const root = new JSDOM(render("abc<references/>def<ref>later</ref>")).window.document;
    expect([...root.querySelectorAll("p")].map((node) => node.textContent)).toEqual(["abcdef[1]"]);
    expect(root.querySelectorAll("[role='doc-endnotes']")).toHaveLength(1);
  });

  it.each<[string, string[]]>([
    ["a\n<references/>\n\nb", ["a", "<br/>b"]],
    ["a\n<references/><references/>\nb", ["a", "b"]],
    ["a\n <references/> <references/>\n\nb", ["a", "<br/>b"]],
    ["a\n\n<references/>\nb", ["a", "<br/>b"]],
    ["a\n\n<references/>\n\nb", ["a", "<br/>", "b"]],
    ["a\n<references/>\n\n\nb", ["a", "<br/>", "b"]],
    ["a\n\n\n<references/>\nb", ["a", "<br/>", "b"]],
    ["a\n<references/>\n<references/>\nb", ["a", "<br/>b"]],
    ["a\n<references/>\n\n<references/>\nb", ["a", "<br/>", "b"]],
    ["<references/>\n\nb", ["<br/>b"]],
    ["<references/>\n", ["<br/>"]],
    ["a\n<references/>\n", ["a", "<br/>"]],
    ["a\n<references>\n</references>\n\nb", ["a", "<br/>b"]],
    ["a\n<references/>\n<!-- note -->\n\nb", ["a", "<br/> b"]],
    ["a\n<references/>\n----\n\nb", ["a", "b"]],
    ["a\n<references/>\n text", ["a"]],
    ["a\n<references/>\n__NOTOC__\n\n\nb", ["a", "<br/>", "<br/>b"]],
    ["a\n<references/>\n[[Category:C]]\n\nb", ["a", "<br/>b"]],
    ["== Heading ==\n\n<references/>\n\nText", ["<br/>Text"]],
    ["== Heading ==\n<references/>\nText", ["Text"]],
    ["== Heading ==\n<references/>\n\n\nText", ["<br/>", "Text"]],
    ["== Heading ==\n\n<references/>\n\n<references/>\nText", ["<br/>", "Text"]],
    ["----\n<references/>\n\nText", ["<br/>Text"]],
    ["* Item\n<references/>\n\nText", ["<br/>Text"]],
    ["<div>Block</div>\n<references/>\n\nText", ["<br/>Text"]],
  ])("counts standalone empty lists as blank lines in %j", (source, expected) => {
    expect(renderedParagraphs(source)).toEqual(expected);
  });

  it("counts an unmatched group's empty list without consuming other notes", () => {
    const html = render('a<ref>source</ref>\n<references group="g"/>\n\nb');
    expect(html).toContain("<p><br/>b</p>");
    expect(html).toContain('id="cite_note-1"');
  });

  it("resets blank-line counting when the list has content", () => {
    for (const lists of [
      "<references/>",
      '<references group="g"/><references/>',
      "<references/><references/>",
    ]) {
      const html = render("a<ref>source</ref>\n" + lists + "\n\nb");
      expect(html.match(/class="references"/gu)).toHaveLength(1);
      expect(html).toContain("<p>b</p>");
      expect(html).not.toContain("<br/>");
    }
    const next = render("a<ref>source</ref>\n<references/>\n<references/>\n\nb");
    expect(next).toContain("<p><br/>b</p>");
  });

  it.each([
    "a\n<references/>\n\nb",
    "== Heading ==\n\n<references/>\n\nb",
    "a\n <references/><references/>\n\nb",
    " a<ref>x</ref>\n <references/>\n \n\nb",
  ])(
    "preserves empty-list spacing through snapshot round trips and hydration in %j",
    async (source) => {
      const parsed = parse(source, { retainSyntax: false });
      const restored = restoreWikitextSnapshot(
        JSON.parse(JSON.stringify(serializeWikitextSnapshot(parsed))),
      );
      const prepared = prepareWikitext(restored);
      expect(prepared.ast).toEqual(restored.ast);
      const snapshot = restoreWikitextRenderSnapshot(
        JSON.parse(JSON.stringify(serializeWikitextRenderSnapshot(prepared))),
      );
      const html = renderToStaticMarkup(<WikitextView snapshot={snapshot} />);
      expect(html).toContain("<p><br/>b</p>");
      const container = document.createElement("div");
      container.innerHTML = html;
      await expectStableHydration(container, <WikitextView snapshot={snapshot} />, "p, br");
    },
  );

  it("resolves list prefixes once per batch after restoring the parsed snapshot", async () => {
    const source = "# A\n<references/># B<ref>x\ny</ref>\n<references/>## [[Page|C]]\n# D";
    const original = parse(source, { retainSyntax: false });
    const restored = restoreWikitextSnapshot(
      JSON.parse(JSON.stringify(serializeWikitextSnapshot(original))),
    );
    const targets: string[] = [];
    const prepared = prepareWikitext(restored, {
      resolveLink: ({ target }) => {
        targets.push(target);
        return { href: `/wiki/${target}` };
      },
    });
    expect(targets).toEqual(["Page"]);
    expect(prepared.ast).toEqual(original.ast);
    const view = <WikitextView snapshot={prepared} />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(view);
    expect(
      Array.from(container.querySelectorAll(".wikitext-view > *"), (child) => child.localName),
    ).toEqual(["ol", "div", "p", "ol"]);
    expect(
      Array.from(
        container.querySelectorAll(".wikitext-view > ol > li"),
        (item) => item.textContent,
      ),
    ).toEqual(["A", "B[1]", "D"]);
    expect(container.querySelector(".mw-references-wrap + p")?.textContent).toBe("## C");
    expect(container.querySelectorAll("ol.references > li")).toHaveLength(1);
    await expectStableHydration(container, view, "ol, li, p, a, sup.reference");
  });

  it("keeps block HTML out of the paragraph after a populated reference section", async () => {
    const view = (
      <WikitextView
        snapshot={prepareWikitext(parse("A<ref>n</ref>\n<references/># A <div>B</div> C"))}
      />
    );
    const container = document.createElement("div");
    container.innerHTML = renderToString(view);
    expect(container.querySelector(".mw-references-wrap + p + div + p")?.textContent).toBe(" C");
    await expectStableHydration(container, view, "p, div, ol.references");
  });

  it("reports conflicting directions even when the first use has no content", () => {
    const root = new JSDOM(
      render('<ref name="x" dir="rtl"/><ref name="x" dir="ltr">body</ref><references/>'),
    ).window.document;
    expect(root.querySelectorAll(".mw-ext-cite-error")).toHaveLength(1);
    expect(root.querySelector("ol.references > li")?.classList.contains("mw-cite-dir-ltr")).toBe(
      true,
    );
  });

  it("normalizes underscores across the name and occurrence separator", () => {
    const root = new JSDOM(render('<ref name="x_">one</ref><ref name="x__">two</ref><references/>'))
      .window.document;
    expect([...root.querySelectorAll("sup.reference")].map((node) => node.id)).toEqual([
      "cite_ref-x_1-0",
      "cite_ref-x_2-0",
    ]);
    expect(
      [...root.querySelectorAll(".mw-cite-backlink a")].map((node) => node.getAttribute("href")),
    ).toEqual(["#cite_ref-x_1-0", "#cite_ref-x_2-0"]);
  });

  it("supports localized error text and placeholders as plain text", () => {
    const html = render(
      '<ref name="&lt;bad&gt;"/>',
      {},
      {
        labels: {
          referenceError: "引用错误",
          referenceMissingContent: "引用 {name} 缺少正文。",
        },
      },
    );
    expect(textOf(html)).toContain("引用错误: 引用 <bad> 缺少正文。");
    expect(html).not.toContain("<bad>");
  });

  it("validates references when their error labels are empty", () => {
    const prepared = prepareWikitext(
      parse('<ref foo="x">invalid</ref><ref name="x"/><references><ref name="x"/></references>'),
      { labels: { referenceInvalidParameter: "", referenceMissingContent: "" } },
    );
    expect(prepared.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "REFERENCE_INVALID",
      "REFERENCE_INVALID_DEFINITION",
      "REFERENCE_MISSING_CONTENT",
    ]);
    const html = renderToStaticMarkup(<WikitextView snapshot={prepared} />);
    expect(new JSDOM(html).window.document.querySelectorAll(".mw-ext-cite-error")).toHaveLength(3);
  });

  it("fills new label defaults when restoring snapshots from before cite errors", () => {
    const serialized = serializeWikitextRenderSnapshot(prepareWikitext(parse("<ref>note</ref>")));
    const labels = serialized.meta.labels as unknown as Record<string, string>;
    delete labels.referenceError;
    delete labels.referenceMissingContent;
    expect(restoreWikitextRenderSnapshot(serialized).meta.labels.referenceError).toBe("Cite error");
    expect(labels.referenceError).toBeUndefined();
  });

  it("restores older lists without item metadata across different groups", () => {
    const serialized = serializeWikitextRenderSnapshot(
      prepareWikitext(parse('<ref group="g">group</ref><ref>default</ref>')),
    );
    const removeItemData = (
      node: typeof serialized.hast | (typeof serialized.hast.children)[number],
    ): void => {
      if (node.type === "element" && node.tagName === "li") {
        delete node.data;
      }
      if (node.type === "root" || node.type === "element") {
        node.children.forEach(removeItemData);
      }
    };
    removeItemData(serialized.hast);
    const snapshot = restoreWikitextRenderSnapshot(serialized);
    const root = new JSDOM(
      renderToStaticMarkup(<WikitextView snapshot={snapshot} idPrefix="old-" />),
    ).window.document;
    expect(root.querySelector("#old-cite_note-1 .reference-text")?.textContent).toBe("group");
    expect(root.querySelector("#old-cite_note-2 .reference-text")?.textContent).toBe("default");
    expect(
      [...root.querySelectorAll(".mw-cite-backlink a")].map((node) => node.getAttribute("href")),
    ).toEqual(["#old-cite_ref-1", "#old-cite_ref-2"]);
  });

  it("lets WikitextFragment render ref content", () => {
    const document = prepareWikitext(parse("<ref>note [[L]]</ref>", { config: ZH_CONFIG }), {
      resolveLink: () => ({ href: "/wiki/L" }),
    });
    const html = renderToStaticMarkup(
      <WikitextView
        snapshot={document}
        idPrefix=""
        semanticComponents={{
          reference: ({ node }) => (
            <span data-fragment-ref="true">
              <WikitextFragment nodes={node.children} />
            </span>
          ),
        }}
      />,
    );
    expect(html).toContain('data-fragment-ref="true"');
    const fragment = /<span data-fragment-ref="true">([\s\S]*?)<\/span>/u.exec(html)?.[1] ?? "";
    expect(fragment).toContain("note");
    expect(fragment).toContain('href="/wiki/L"');
  });
});
