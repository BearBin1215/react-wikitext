import type { Root } from "hast";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";
import { getSourceText } from "react-wikitext/query";
import { WikitextView } from "react-wikitext/view";
import { prepare } from "../helpers/parse";

describe("headings outside the section list", () => {
  it("routes each link segment separately without reserving an anchor or TOC position", () => {
    const calls: string[][] = [];
    const snapshot = prepare("=== [[A|中文 ===\n续文]]\n== 中文 ==", {
      headingIdStrategy: "mediawiki",
      toc: { minHeadings: 1 },
      resolveLink: ({ target }, { document, node }) => {
        const source = getSourceText(document, node);
        calls.push([target, source, getSourceText(document, node.children[0]!)]);
        return { href: source.startsWith("[[") ? "/heading" : "/body" };
      },
    });
    expect(calls).toEqual([
      ["A", "[[A|中文", "中文"],
      ["A", "续文]]", "续文"],
    ]);
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
    expect(restored.hast).toEqual(snapshot.hast);
    expect(restored.headings).toEqual(snapshot.headings);
    expect(restored.headings).toMatchObject([{ level: 2, id: "中文", text: "中文" }]);

    const view = document.createElement("div");
    view.innerHTML = renderToStaticMarkup(<WikitextView snapshot={restored} />);
    const heading = view.querySelector(".wikitext-view > h3");
    expect(heading?.hasAttribute("id")).toBe(false);
    expect(heading?.querySelector("[id]")).toBeNull();
    expect(heading?.querySelector('a[href="/heading"]')?.textContent).toBe("中文");
    expect(view.querySelector('h3 + p > a[href="/body"]')?.textContent).toBe("续文");
    expect(view.querySelector("p + .toc + .mw-heading > h2")?.id).toBe("中文");
    expect(view.querySelectorAll(".toc li")).toHaveLength(1);
  });

  it.each(["Demo", "Demo#Section", "#Section"])(
    "keeps a section for the same-page target %s",
    (target) => {
      const snapshot = prepare("== [[" + target + "|Title ==\nBody]]", {
        headingIdStrategy: "mediawiki",
      });
      expect(snapshot.headings).toMatchObject([{ id: "Title", text: "Title" }]);
    },
  );

  it("restores a section when an explicit TOC breaks the target", () => {
    const calls: string[] = [];
    const snapshot = prepare("== [[A__TOC__B|Title ==\nBody]] [[C]]", {
      resolveLink: ({ target }) => {
        calls.push(target);
        return { href: "/" + target };
      },
    });
    expect(calls).toEqual(["C"]);
    expect(snapshot.headings).toMatchObject([{ text: "[[AB|Title" }]);
  });

  it("lifts an explicit TOC out of a bare heading even when ids are disabled", () => {
    const snapshot = prepare("== A__TOC__[[A|B ==\n续文]]\n== C ==", {
      headingIdStrategy: "none",
    });
    expect(snapshot.headings).toMatchObject([{ text: "C" }]);
    const view = document.createElement("div");
    view.innerHTML = renderToStaticMarkup(<WikitextView snapshot={snapshot} />);
    expect(view.querySelector(".toc + h2")?.textContent).toBe("AB");
  });

  it("treats a replacement heading from a rehype plugin as a new section", () => {
    const snapshot = prepare("== [[A|Original ==\ncontinued]]", {
      rehypePlugins: [
        () => (tree: Root) => {
          tree.children[0] = {
            type: "element",
            tagName: "h4",
            properties: {},
            children: [{ type: "text", value: "Replacement" }],
          };
        },
      ],
    });
    expect(snapshot.headings).toMatchObject([{ level: 4, id: "Replacement" }]);
  });
});
