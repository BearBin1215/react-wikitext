import { describe, expect, it, vi } from "vitest";
import { renderView } from "../helpers/parse";

const resolveImage = () => ({ src: "https://example.com/gallery.png" });

describe("gallery file links", () => {
  it("does not request description links by default or for an empty link=", () => {
    const resolveLink = vi.fn(() => ({ href: "/wiki/File:Example" }));
    const root = document.createElement("div");
    root.innerHTML = renderView(
      "<gallery>A.png\nB.png|link=</gallery>",
      {},
      { resolveImage, resolveLink },
    );
    expect(root.querySelectorAll(".wikitext-gallery__item--media img")).toHaveLength(2);
    expect(root.querySelector("a")).toBeNull();
    expect(resolveLink).not.toHaveBeenCalled();
  });

  it("uses the file link resolver and preserves the source line and separate caption", () => {
    const line = "A.png|link=some__target%20page#Frag|Caption";
    const source = "<gallery>" + line + "</gallery>";
    const root = document.createElement("div");
    root.innerHTML = renderView(
      source,
      {},
      {
        resolveImage,
        resolveLink(request, { node }) {
          expect(request).toEqual({
            kind: "internal",
            target: "some__target page#Frag",
            page: "some__target page",
            fragment: "Frag",
          });
          expect(node).toMatchObject({ type: "link", ...request });
          expect(source.slice(node.origin!.start, node.origin!.end)).toBe(line);
          return { href: "/wiki/Resolved#Frag", target: "_blank" };
        },
      },
    );
    const anchor = root.querySelector(".wikitext-gallery__item > a");
    expect(anchor?.querySelector("img.wikitext-gallery__image")).toBeTruthy();
    expect(anchor?.getAttribute("href")).toBe("/wiki/Resolved#Frag");
    expect(anchor?.getAttribute("title")).toBe("Some target page");
    expect(anchor?.getAttribute("target")).toBe("_blank");
    expect(anchor?.classList.contains("mw-file-description")).toBe(false);
    expect(root.querySelector(".wikitext-gallery__item > figcaption")?.textContent).toBe("Caption");
  });

  it.each([
    ["A<!--comment-->B", "AB"],
    ["Page<b>2</b>", "Page2"],
    ["[[A|B]]", "B"],
  ])("extracts the visible image target from %s for both kinds of files", (target, expected) => {
    const seen: string[] = [];
    const item = "A.png|link=" + target;
    renderView(
      "[[File:" + item + "]]\n<gallery>" + item + "</gallery>",
      {},
      {
        resolveImage,
        resolveLink(request) {
          seen.push(request.target);
          return { href: "/wiki/target" };
        },
      },
    );
    expect(seen).toEqual([expected, expected]);
  });

  it.each(["A%5BX", "A&#91;X", "A%2520B", "A/.._"])(
    "discards an invalid target %s before invoking the router",
    (target) => {
      const seen: string[] = [];
      const item = "A.png|link=" + target;
      const root = document.createElement("div");
      root.innerHTML = renderView(
        "[[File:A.png|thumb|link=" + target + "]]\n<gallery>" + item + "</gallery>",
        {},
        {
          resolveImage,
          resolveLink(request) {
            seen.push(request.target);
            return { href: "/wiki/target" };
          },
        },
      );
      expect(seen).toEqual(["File:A.png"]);
      expect(root.querySelector("figcaption")?.textContent).toBe(
        "link=" + target.replace("&#91;", "["),
      );
      expect(root.querySelector(".wikitext-gallery__item a")).toBeNull();
    },
  );

  it("uses the external URL unless navigation is rejected or filtered", () => {
    const source = "<gallery>A.png|link=https://example.com/page</gallery>";
    const html = renderView(source, {}, { resolveImage });
    expect(html).toContain('<a href="https://example.com/page" rel="nofollow"><img');
    for (const resolved of [null, {}, { href: "javascript:alert(1)" }]) {
      const result = renderView(source, {}, { resolveImage, resolveLink: () => resolved });
      expect(result).toContain("wikitext-gallery__image");
      expect(result).not.toContain("<a ");
    }
  });

  it("retains the file name and skips link requests for missing or filtered images", () => {
    const resolveLink = vi.fn(() => ({ href: "/wiki/Example" }));
    const root = document.createElement("div");
    root.innerHTML = renderView(
      "<gallery>A.png|link=Page\nB.png|link=Other</gallery>",
      {},
      {
        resolveImage: ({ name }) => (name === "A.png" ? undefined : { src: "javascript:alert(1)" }),
        resolveLink,
      },
    );
    expect(
      Array.from(
        root.querySelectorAll(".wikitext-gallery__item--placeholder .wikitext-gallery__label"),
        (label) => label.textContent,
      ),
    ).toEqual(["A.png", "B.png"]);
    expect(root.querySelector("a, img")).toBeNull();
    expect(resolveLink).not.toHaveBeenCalled();
  });
});
