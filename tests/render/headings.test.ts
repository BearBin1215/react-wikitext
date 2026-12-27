import { describe, expect, it } from "vitest";
import type { WikitextHeadingIdStrategy } from "@/snapshots/render";
import {
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";
import { prepare, renderView } from "../helpers/parse";

function headingIds(source: string, strategy: WikitextHeadingIdStrategy = "instance") {
  return prepare(source, { headingIdStrategy: strategy }).headings.map((heading) => heading.id);
}

describe("heading ids", () => {
  it("generates MediaWiki-style logical anchors", () => {
    expect(headingIds("== Hello world ==\n=== 中文 标题 ===")).toEqual([
      "Hello_world",
      "中文_标题",
    ]);
  });

  it("assigns unique heading ids and matching TOC links despite suffix and case collisions", () => {
    const source = "__TOC__\n\n== Same ==\n== Same 2 ==\n== Same ==\n== same ==\n== Same 3 ==";
    const ids = ["Same", "Same_2", "Same_3", "same_4", "Same_3_2"];

    const view = document.createElement("div");
    view.innerHTML = renderView(source);
    expect(Array.from(view.querySelectorAll(".mw-heading > h2"), (node) => node.id)).toEqual(ids);
    expect(
      Array.from(view.querySelectorAll(".toc a"), (link) => link.getAttribute("href")),
    ).toEqual(ids.map((id) => `#${id}`));
  });

  it("collects raw HTML headings and renders them as headings", () => {
    expect(headingIds("<h2>HTML</h2>\n\n== Wiki ==")).toEqual(["HTML", "Wiki"]);
    const html = renderView("<h2>HTML</h2>");
    expect(html).toContain('<div class="mw-heading mw-heading2"><h2');
    expect(html).toContain('id="HTML">HTML</h2>');
  });

  it("uses the modern MediaWiki heading DOM", () => {
    const html = renderView("== A heading ==");
    expect(html).toContain(
      '<div class="mw-heading mw-heading2"><h2 id="A_heading">A heading</h2></div>',
    );
    expect(html).not.toContain("mw-headline");
  });

  it("strips link and quote markup from ids", () => {
    expect(headingIds("== [[Target|Label]] '''bold''' ==")).toEqual(["Label_bold"]);
  });

  it("falls back to section numbers for empty headings", () => {
    expect(headingIds("== ==\n== ==")).toEqual(["section-1", "section-2"]);
  });

  it("omits both anchor forms with the none strategy", () => {
    const source = "== 中文 & %41 ==";
    const headings = prepare(source, { headingIdStrategy: "none" }).headings;
    expect(headings[0]?.id).toBeUndefined();
    expect(headings[0]?.text).toBe("中文 & %41");
    expect(headings[0]?.level).toBe(2);
    const html = renderView(source, {}, { headingIdStrategy: "none" });
    expect(html).not.toContain(" id=");
    expect(html).toContain("<h2>中文 &amp; %41</h2>");
  });

  it("decodes only generated link text and keeps resolver targets and source ranges", () => {
    const view = document.createElement("div");
    const links: string[][] = [];
    view.innerHTML = renderView(
      "[[A%20B]] [[%E4%B8%AD]] [[A%20B|X%20Y]] [[A+B]] [[A%20B%]] [[%3AA]]",
      {},
      {
        resolveLink: ({ target }, { document, node }) => {
          const { start, end } = node.children[0]!.origin!;
          links.push([target, document.source.slice(start, end)]);
          return { href: "/wiki/" + target };
        },
      },
    );
    expect(links).toEqual([
      ["A%20B", "A%20B"],
      ["%E4%B8%AD", "%E4%B8%AD"],
      ["A%20B", "X%20Y"],
      ["A+B", "A+B"],
      ["A%20B%", "A%20B%"],
      ["%3AA", "%3AA"],
    ]);
    expect(Array.from(view.querySelectorAll("a"), (link) => link.textContent)).toEqual([
      "A B",
      "中",
      "X%20Y",
      "A+B",
      "A B%",
      "A",
    ]);
  });

  it("protects literal percent escapes in TOC and self links with instance prefixes", () => {
    const view = document.createElement("div");
    view.innerHTML = renderView(
      "__TOC__\n[[Demo#%2541]]\n== %41 ==",
      { idPrefix: "article-" },
      { headingIdStrategy: "instance" },
    );
    expect(view.querySelector(".mw-selflink-fragment")?.textContent).toBe("Demo#%41");
    expect(view.querySelector(".mw-heading > h2")?.id).toBe("article-%41");
    expect(view.querySelector("h2 > span")?.id).toBe("article-.2541");
    expect(
      Array.from(view.querySelectorAll(".toc a, .mw-selflink-fragment"), (link) =>
        link.getAttribute("href"),
      ),
    ).toEqual(["#article-%2541", "#article-%2541"]);
  });

  it("truncates long anchors by Unicode code point", () => {
    const text = "😀".repeat(1025);
    expect(headingIds(`== ${text} ==`)).toEqual(["😀".repeat(1024)]);
  });

  it("rebuilds fallback anchors exactly once when restoring snapshots", () => {
    const prepared = prepare("__TOC__\n== 中文 & %41 ==\n== 中文 & %41 ==");
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    expect(restored.hast).toEqual(prepared.hast);
    expect(restored.headings).toEqual(prepared.headings);
  });
});
