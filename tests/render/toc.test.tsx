import { renderToStaticMarkup, renderToString } from "react-dom/server";
import type { Root } from "hast";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  prepareWikitext,
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import { parse, prepare, renderView } from "../helpers/parse";
import { expectStableHydration } from "../helpers/hydration";

const FOUR_HEADINGS = "== A ==\n=== A1 ===\n== B ==\n== C ==";
const TOC_PRIORITY_CASES: [string, string, { toc?: false }, boolean][] = [
  ["automatic TOC", `${FOUR_HEADINGS}\n__NOTOC__`, {}, false],
  ["__TOC__ before __NOTOC__", `__TOC__\n__NOTOC__\n== H ==`, {}, true],
  ["__NOTOC__ before __TOC__", `__NOTOC__\n__TOC__\n== H ==`, {}, true],
  ["__FORCETOC__ before __NOTOC__", `__FORCETOC__\n__NOTOC__\n== H ==`, {}, true],
  ["__NOTOC__ before __FORCETOC__", `__NOTOC__\n__FORCETOC__\n== H ==`, {}, true],
  ["host setting with __TOC__", `__TOC__\n__NOTOC__\n== H ==`, { toc: false }, false],
  ["host setting with __FORCETOC__", `__FORCETOC__\n__NOTOC__\n== H ==`, { toc: false }, false],
];

function tocOf(html: string): string {
  const dom = new JSDOM(html);
  return dom.window.document.querySelector(".toc")?.outerHTML ?? "";
}

describe("table of contents", () => {
  it("auto-generates a nested TOC for four or more headings", () => {
    const html = renderView(FOUR_HEADINGS);
    const toc = tocOf(html);
    expect(toc).not.toBe("");
    expect(toc).toContain("Contents");
    expect(toc).toContain('href="#A"');
    expect(toc).toContain('href="#A1"');
    expect(toc).toContain('href="#B"');
    expect(toc).toContain('href="#C"');
    expect(toc).toContain('role="list"');
    expect(toc).toContain("toclevel-1");
    expect(toc).toContain("toclevel-2");
    expect(toc).toContain('class="tocnumber">1</span>');
    expect(toc).toContain('class="tocnumber">1.1</span>');
    expect(html.indexOf('class="toc"')).toBeLessThan(html.indexOf('id="A"'));
  });

  it("keeps a TOC when __TOC__ sits inside another element", () => {
    const sources = [
      `<div>__TOC__</div>\n\n${FOUR_HEADINGS}`,
      `* item __TOC__\n\n${FOUR_HEADINGS}`,
      `'''a __TOC__ b'''\n\n${FOUR_HEADINGS}`,
    ];
    for (const source of sources) {
      const html = renderView(source);
      expect(html.match(/class="toc"/gu)).toHaveLength(1);
      expect(html).toContain('href="#A"');
    }
  });

  it("generates an automatic TOC for headings wrapped in a block element", () => {
    const html = renderView(`<div>\n== A ==\n</div>\n=== B ===\n== C ==\n== D ==`);
    expect(html.match(/class="toc"/gu)).toHaveLength(1);
    expect(html).toContain('href="#A"');
  });

  it("does not auto-generate a TOC below the heading threshold", () => {
    expect(renderView("== A ==\n== B ==\n== C ==")).not.toContain('class="toc"');
  });

  it("places an explicit TOC at its source position", () => {
    const html = renderView("lead\n\n__TOC__\n\n== A ==\n== B ==");
    expect(html).toContain('class="toc"');
    expect(html.indexOf("lead")).toBeLessThan(html.indexOf('class="toc"'));
    expect(html.indexOf('class="toc"')).toBeLessThan(html.indexOf('id="A"'));
  });

  it.each([
    ["A__TOC__B__TOC__C", ["A", "toc", "BC"]],
    ["__TOC__ B", ["toc", " B"]],
    ["A __TOC__", ["A ", "toc"]],
    ["A\nB__TOC__C\nD", ["A", "B", "toc", "C", "D"]],
    ["A\n__TOC__\nB", ["A", "toc", "B"]],
    ["A\n\n__TOC__\n\nB", ["A", "toc", "B"]],
    ["A\n __TOC__\nB", ["A", "toc", "B"]],
    ["A__TOC__B\n__TOC__\nC", ["A", "toc", "B", "C"]],
    ["A__TOC__B\n\nC__TOC__D", ["A", "toc", "B", "CD"]],
    ["A\n__TOC__\nB\n__TOC__\nC", ["A", "toc", "B", "C"]],
    ["A\n__TOC__\nB\n__TOC__\n__TOC__\nC", ["A", "toc", "B", "<br>C"]],
    ["A__TOC__B\n__TOC__\n\nC", ["A", "toc", "B", "<br>C"]],
  ])("keeps the first TOC in reading order without empty paragraphs: %s", (source, expected) => {
    const container = document.createElement("div");
    container.innerHTML = renderView(`${source}\n== H ==`);
    expect(
      Array.from(container.querySelectorAll(".wikitext-view > *"), (node) =>
        node.tagName === "P" ? node.innerHTML : node.classList[0],
      ),
    ).toEqual([...expected, "mw-heading"]);
  });

  it.each([
    ["A__TOC__B__TOC__C", false],
    ["A__TOC__B__TOC__C\n== H ==", true],
    ["A__TOC__B__TOC__C\n__NOTOC__\n== H ==", true],
  ])("preserves paragraph boundaries without visible controls: %s", (source, disabled) => {
    const container = document.createElement("div");
    container.innerHTML = renderView(source, {}, disabled ? { toc: false } : {});
    expect(
      Array.from(container.querySelectorAll(".wikitext-view > p"), (p) => p.textContent),
    ).toEqual(["A", "BC"]);
    expect(container.querySelector(".toc")).toBeNull();
  });

  it.each([
    ["A__TOC__B__TOC__C", "p", "BC"],
    ["'''A__TOC__B'''", "p > b", "B"],
    ["<p>A__TOC__B</p>", "p", "B"],
    ["[[X|A__TOC__B]]", "p > a", "B"],
  ])("preserves formatting and hydrates the restored TOC: %s", async (source, selector, after) => {
    const snapshot = prepare(`${source}\n== H ==`, { resolveLink: () => ({ href: "/wiki/X" }) });
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
    const view = <WikitextView snapshot={restored} idPrefix="test-" />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(view);
    expect(
      Array.from(
        container.querySelectorAll(`.wikitext-view > ${selector}`),
        (node) => node.textContent,
      ),
    ).toEqual(["A", after]);
    expect(container.querySelectorAll(".wikitext-view > p + .toc + p")).toHaveLength(1);
    expect(container.querySelector(".toc a")?.getAttribute("href")).toBe("#test-H");
    await expectStableHydration(container, view, ".wikitext-view > p, .toc, a");
  });

  it("does not reopen an outer link across a TOC after a nested link", async () => {
    const snapshot = prepare("[https://example.org a [[X|label]] b__TOC__c]\n== H ==", {
      resolveLink: ({ kind }) => (kind === "internal" ? { href: "/wiki/X" } : undefined),
    });
    const view = <WikitextView snapshot={snapshot} />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(view);
    expect(Array.from(container.querySelectorAll("p a"), (link) => link.textContent)).toEqual([
      "a ",
      "label",
    ]);
    expect(container.querySelector(".toc + p")?.innerHTML).toBe("c");
    await expectStableHydration(container, view, ".toc, p, a");
  });

  it("keeps a heading containing a TOC marker as one navigation target", async () => {
    const snapshot = prepare("== A__TOC__B ==\nC__TOC__D");
    const view = <WikitextView snapshot={snapshot} idPrefix="test-" />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(view);
    expect(container.querySelectorAll(".toc + .mw-heading > h2#test-AB")).toHaveLength(1);
    expect(container.querySelector(".toc a")?.getAttribute("href")).toBe("#test-AB");
    expect(container.querySelector("p")?.textContent).toBe("CD");
    await expectStableHydration(container, view, ".toc, h2");
  });

  it("keeps a TOC in its file caption without moving hidden markers to the first heading", () => {
    const container = document.createElement("div");
    container.innerHTML = renderView(`[[File:X|__TOC__]]\nA__TOC__B\n${FOUR_HEADINGS}`);
    expect(container.querySelector(".toc")).toBeNull();
    expect(container.querySelector("p")?.textContent).toMatch(/ AB$/u);
    container.innerHTML = renderView(`[[File:X|thumb|__TOC__]]\nA__TOC__B\n${FOUR_HEADINGS}`);
    expect(container.querySelectorAll(".toc")).toHaveLength(1);
    expect(container.querySelector("figcaption > .toc")).not.toBeNull();
    expect(container.querySelector("p")?.textContent).toBe("AB");
  });

  it.each(TOC_PRIORITY_CASES)(
    "resolves TOC directive priority for %s",
    (_name, source, options, visible) => {
      const html = renderView(source, {}, options);
      expect(html.includes('class="toc"')).toBe(visible);
    },
  );

  it("keeps heading data when __NOTOC__ hides the automatic TOC", () => {
    const snapshot = prepare(`${FOUR_HEADINGS}\n__NOTOC__`);
    expect(snapshot.headings).toHaveLength(4);
    expect(renderToStaticMarkup(<WikitextView snapshot={snapshot} />)).not.toContain('class="toc"');
  });

  it.each([
    "{{T|__TOC__|__NOTOC__}}",
    "{{T|<ref>__TOC__</ref>}}\n<references/>",
    "{{#if:|<ref>__TOC__</ref>|a}}",
    "{{{A|<ref>__TOC__</ref>}}}",
    "<ref>{{T|__TOC__}}</ref><references/>",
    '<references><ref name="unused">__TOC__</ref></references>',
    "<poem>__FORCETOC__</poem>",
    "<ref>__FORCETOC__</ref><references/>",
  ])("does not force a TOC from %s", (source) => {
    expect(renderView(source + "\n== H ==")).not.toContain('class="toc"');
  });

  it.each([
    ["<poem>__NOTOC__</poem>", false],
    ["<ref>__NOTOC__</ref>", true],
    ["<ref>__NOTOC__</ref><references/>", false],
    ['<ref follow="x">__NOTOC__</ref><references/>', false],
  ] as const)(
    "determines automatic visibility before appending missing lists for %s",
    (source, visible) => {
      expect(renderView(source + "\n" + FOUR_HEADINGS).includes('class="toc"')).toBe(visible);
    },
  );

  it.each([
    ["<ref>R__TOC__S</ref><poem>A__TOC__B</poem><references/>", ".poem"],
    ["<ref>R__TOC__S</ref><references/><poem>A__TOC__B</poem>", ".references"],
    ["<ref>R__TOC__S</ref>", ".references"],
    ['<ref follow="x">R__TOC__S</ref><references/>', ".references"],
  ])("uses the first rendered extension position after restoring %s", (source, selector) => {
    const snapshot = prepare("P__TOC__Q\n\n" + source + "\n== H ==");
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(<WikitextView snapshot={restored} />);
    expect(container.querySelectorAll(".toc")).toHaveLength(1);
    expect(container.querySelector(selector + " .toc")).not.toBeNull();
    expect(container.querySelector(".wikitext-view > p")?.textContent).toBe("P");
    expect(container.querySelector(".wikitext-view > p + p")?.textContent).toMatch(/^Q/u);
  });

  it.each(["", "\n== H =="])(
    "keeps a standalone TOC out of inline footnote text with heading %s",
    (heading) => {
      const snapshot = prepare("<ref>__TOC__</ref><references/>" + heading);
      const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
      const render = (value: typeof snapshot) =>
        renderToStaticMarkup(<WikitextView snapshot={value} idPrefix="test-" />);
      const container = document.createElement("div");
      container.innerHTML = render(restored);
      expect(render(restored)).toBe(render(snapshot));
      expect(container.querySelectorAll(".references li > .toc")).toHaveLength(heading ? 1 : 0);
      expect(container.querySelector(".reference-text .toc")).toBeNull();
    },
  );

  it("does not treat source data attributes as TOC markers", () => {
    const html = renderView('<table data-wikitext-toc="toc"><tr><td>x</td></tr></table>');
    expect(html).toContain("<table");
    expect(html).not.toContain('class="toc"');
  });

  it("uses the MediaWiki 1.43 TOC container and toggle markup", () => {
    const html = renderView(FOUR_HEADINGS);
    expect(html).toContain(
      'id="toc" class="toc" role="navigation" aria-labelledby="mw-toc-heading"',
    );
    expect(html).toContain('id="toctogglecheckbox" class="toctogglecheckbox"');
    expect(html).toContain(
      'aria-labelledby="toctoggle-name toctogglelabel" aria-controls="mw-toc-list"',
    );
    expect(html).toContain('<div class="toctitle">');
    expect(html).toContain('<h2 id="mw-toc-heading">Contents</h2>');
    expect(html).toContain('<span class="toctogglespan">');
    expect(html).toContain('class="toctogglelabel"');
    expect(html).toContain('for="toctogglecheckbox"');
    expect(html).toContain('data-hide="hide"');
    expect(html).toContain('data-show="show"');
    expect(html).toContain(
      'id="toctoggle-name" class="toctoggleaccessible">Toggle table of contents</span>',
    );
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('aria-label="Toggle table of contents"');
  });

  it("maps the TOC controls and labelledby through the instance prefix", () => {
    const html = renderView(
      "__TOC__\n\n== A ==\n== B ==",
      { idPrefix: "inst-" },
      { headingIdStrategy: "instance" },
    );
    expect(html).toContain('id="inst-toc"');
    expect(html).toContain('aria-labelledby="inst-mw-toc-heading"');
    expect(html).toContain('id="inst-mw-toc-heading"');
    expect(html).toContain('id="inst-toctogglecheckbox"');
    expect(html).toContain('for="inst-toctogglecheckbox"');
    expect(html).toContain('id="inst-toctoggle-name"');
    expect(html).toContain('id="inst-toctogglelabel"');
    expect(html).toContain(
      'aria-labelledby="inst-toctoggle-name inst-toctogglelabel" aria-controls="inst-mw-toc-list"',
    );
    expect(html).toContain('id="inst-mw-toc-list"');
  });

  it("maps TOC links through the instance prefix", () => {
    const html = renderView(
      "__TOC__\n\n== A ==\n== B ==",
      { idPrefix: "inst-" },
      { headingIdStrategy: "instance" },
    );
    expect(html).toContain('href="#inst-A"');
    expect(html).toContain('id="inst-A"');
  });

  it("renders plain TOC labels when heading ids are disabled", () => {
    const html = renderView("__TOC__\n\n== A ==\n== B ==", {}, { headingIdStrategy: "none" });
    const toc = tocOf(html);
    expect(toc).toContain('<span><span class="tocnumber">1</span>');
    expect(toc).not.toContain("<a");
  });

  it("keeps a TOC after serializing and restoring the render document", () => {
    const prepared = prepare(FOUR_HEADINGS, { headingIdStrategy: "mediawiki" });
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    const html = renderToStaticMarkup(<WikitextView snapshot={restored} />);
    expect(html.match(/class="toc"/gu)).toHaveLength(1);
    expect(html).toContain('href="#A"');
    expect(restored.headings).toEqual(prepared.headings);
    expect(html).toContain('<h2 id="mw-toc-heading">Contents</h2>');
    expect(html).not.toContain('<h2 id="mw-toc-heading"><span class="mw-headline"');
  });

  it("keeps the configured columns after restoring a snapshot", () => {
    const prepared = prepare(FOUR_HEADINGS, {
      headingIdStrategy: "mediawiki",
      toc: { columns: 3 },
    });
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    const html = renderToStaticMarkup(<WikitextView snapshot={restored} />);
    expect(html).toContain("wikitext-toc--columns-3");
  });

  it("honors the toc option for thresholds, columns and disabling", () => {
    expect(renderView(FOUR_HEADINGS)).toContain('class="toc"');
    expect(renderView(FOUR_HEADINGS, {}, { toc: { minHeadings: 5 } })).not.toContain('class="toc"');
    expect(renderView("== A ==\n== B ==", {}, { toc: { minHeadings: 2 } })).toContain(
      'class="toc"',
    );
    expect(renderView(FOUR_HEADINGS, {}, { toc: { columns: 3 } })).toContain(
      "wikitext-toc--columns-3",
    );
    expect(renderView(`__TOC__\n\n${FOUR_HEADINGS}`, {}, { toc: false })).not.toContain(
      'class="toc"',
    );
  });

  it("supports __FORCETOC__ without the default threshold", () => {
    expect(renderView("== A ==\n== B ==\n__FORCETOC__")).toContain('class="toc"');
  });

  it("uses the final heading list for the automatic TOC threshold", () => {
    const document = prepareWikitext(parse("== A ==\n== B =="), {
      headingIdStrategy: "mediawiki",
      rehypePlugins: [
        () => (tree: Root) => {
          for (const text of ["C", "D"]) {
            tree.children.push({
              type: "element",
              tagName: "h2",
              properties: {},
              children: [{ type: "text", value: text }],
            });
          }
        },
      ],
    });
    const html = renderToStaticMarkup(<WikitextView snapshot={document} />);
    expect(html).toContain('class="toc"');
    expect(html).toContain('href="#C"');
    expect(html).toContain('href="#D"');
  });
});
