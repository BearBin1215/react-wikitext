import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  getSourceText,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
} from "react-wikitext/ast";
import {
  prepareWikitext,
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import { parse, renderView } from "../helpers/parse";
import { expectStableHydration } from "../helpers/hydration";
import fixtures from "../fixtures/mediawiki/cases.json";

describe("table captions", () => {
  it("keeps split rows and captions in source order with their own source ranges", () => {
    const source = "{|\n|- class=before\n| A\n|+ class=caption | C\n| B\n|}";
    const parsed = parse(source);
    const table = parsed.ast.children.find((node) => node.type === "table")!;
    expect(table.children.map((node) => node.type)).toEqual([
      "tableRow",
      "tableCaption",
      "tableRow",
    ]);
    expect(table.children.map((node) => getSourceText(parsed, node).trim())).toEqual([
      "|- class=before\n| A",
      "|+ class=caption | C",
      "| B",
    ]);
    const [first, , last] = table.children;
    expect(first?.type === "tableRow" && first.attributes).toEqual([
      expect.objectContaining({ name: "class", value: "before" }),
    ]);
    expect(last?.type === "tableRow" && last.attributes).toEqual([]);
  });

  it("hydrates an indented table with a block caption between rows", async () => {
    const source = " : {|\n| a\n|+ class=cap | A\n* B\nC\n| x\n\n\n|}\n\n\nnext";
    const snapshot = prepareWikitext(parse(source));
    expect(snapshot.diagnostics).toEqual([]);
    const view = <WikitextView snapshot={snapshot} />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(view);
    const table = container.querySelector("dl > dd > table")!;
    expect(table.querySelector("tbody + caption.cap > ul > li")?.textContent).toBe("B");
    expect(table.querySelector("caption + tbody td > p > br")).not.toBeNull();
    expect(container.querySelector("dl + p")?.innerHTML).toBe("<br>next");
    await expectStableHydration(
      container,
      view,
      "dl, dd, table, caption, ul, li, tbody, td, p, br",
    );
  });

  it("preserves captions and reference order through snapshot restoration and hydration", async () => {
    const parsed = parse(fixtures.cases["table-caption-multiple"], { retainSyntax: false });
    const restoredParsed = restoreWikitextSnapshot(serializeWikitextSnapshot(parsed));
    const snapshot = prepareWikitext(restoredParsed);
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
    const view = (value: typeof snapshot) => <WikitextView snapshot={value} idPrefix="table-" />;
    const html = renderToString(view(prepareWikitext(parsed)));
    expect(renderToString(view(restored))).toBe(html);
    const container = document.createElement("div");
    container.innerHTML = html;
    expect(Array.from(container.querySelectorAll("table > *"), (node) => node.localName)).toEqual([
      "tbody",
      "caption",
      "tbody",
      "caption",
      "tbody",
    ]);
    expect(
      Array.from(container.querySelectorAll("sup.reference"), (node) => node.textContent),
    ).toEqual(["[1]", "[2]", "[3]", "[4]", "[5]"]);
    expect(
      Array.from(container.querySelectorAll(".reference-text"), (node) => node.textContent),
    ).toEqual(["A", "C", "B", "D", "E"]);
    for (const link of container.querySelectorAll("sup.reference a, .mw-cite-backlink a")) {
      expect(container.querySelector(link.getAttribute("href")!)).not.toBeNull();
    }
    await expectStableHydration(
      container,
      view(restored),
      "table, caption, tbody, tr, td, sup.reference, ol.references > li",
    );
  });

  it("limits row spans to each caption-separated group while sharing the table width", () => {
    const container = document.createElement("div");
    container.innerHTML = renderView("{|\n| rowspan=3 | A\n|+ Caption\n| B || C\n|-\n| D\n|}");
    expect(container.querySelector("td[rowspan]")?.getAttribute("rowspan")).toBe("1");
    expect(Array.from(container.querySelectorAll("tr"), (row) => row.children.length)).toEqual([
      2, 2, 2,
    ]);
    expect(container.querySelectorAll(".wikitext-table__cell--filler")).toHaveLength(2);
  });

  it("keeps the filler budget shared across all caption-separated groups", () => {
    const groups = Array.from(
      { length: 12 },
      (_value, index) =>
        `|+ Caption ${index}\n| A\n|-\n| ${Array.from({ length: 100 }, () => "B").join(" || ")}`,
    );
    const html = renderView(["{|", ...groups, "|}"].join("\n"));
    expect(html).not.toContain("wikitext-table__cell--filler");
    expect(html.match(/<caption\b/gu)).toHaveLength(12);
    expect(html.match(/<td\b/gu)).toHaveLength(1212);
  });
});
