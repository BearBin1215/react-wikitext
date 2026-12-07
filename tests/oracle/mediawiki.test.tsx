import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WikitextView } from "@/view";
import fixtures from "../fixtures/mediawiki/cases.json";
import { prepare } from "../helpers/parse";

afterEach(cleanup);

function normalizeText(text: string | null): string {
  return (text ?? "").replace(/[ \t\n\f\r]+/gu, " ").replace(/^ | $/gu, "");
}

function structure(root: ParentNode, indent = ""): string[] {
  const lines: string[] = [];
  for (const node of root.childNodes) {
    if (node instanceof Element) {
      const classes = [...node.classList].filter(
        (token) => !token.startsWith("wikitext-") && token !== "new",
      );
      // oxlint-disable-next-line unicorn/no-array-sort -- 测试与项目共用 ES2022 类型配置。
      classes.sort();
      lines.push(indent + [node.localName, ...classes].join("."));
      lines.push(...structure(node, indent + "  "));
    } else if (node.nodeType === Node.TEXT_NODE) {
      const text = normalizeText(node.textContent);
      if (text) {
        lines.push(indent + "# " + text);
      }
    }
  }
  return lines;
}

function paragraphAndHeadingText(root: ParentNode): string[] {
  // 比较整段文本，保留相邻行内元素间的空格。
  return Array.from(root.querySelectorAll("p, h2"), (node) => normalizeText(node.textContent));
}

function referenceNavigation(root: ParentNode): (string | null)[][] {
  return Array.from(
    root.querySelectorAll(
      "sup.reference, ol.references > li, sup.reference a, .mw-cite-backlink a",
    ),
    (node) => [node.localName, node.id, node.getAttribute("href")],
  );
}

describe("MediaWiki 1.43 渲染对照", () => {
  it.each(Object.entries(fixtures.cases))("%s", (id, source) => {
    const expected = document.createElement("template");
    expected.innerHTML = readFileSync(
      new URL("../fixtures/mediawiki/expected/" + id + ".html", import.meta.url),
      "utf8",
    );

    const { container } = render(
      <WikitextView
        snapshot={prepare(source, {
          resolveLink: ({ target }) => ({ href: "/wiki/" + encodeURIComponent(target) }),
          headingIdStrategy: "mediawiki",
        })}
      />,
    );
    // React 可以用多个相邻文本节点表示同一段文本，HTML 解析会把它们合并。
    const view = container.firstElementChild!.cloneNode(true) as Element;
    view.normalize();
    expect(structure(view)).toEqual(structure(expected.content));
    expect(paragraphAndHeadingText(view)).toEqual(paragraphAndHeadingText(expected.content));
    if (id.startsWith("references-")) {
      expect(referenceNavigation(view)).toEqual(referenceNavigation(expected.content));
    }
  });
});
