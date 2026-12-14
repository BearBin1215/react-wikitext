import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WikitextView } from "@/view";
import fixtures from "../fixtures/mediawiki/cases.json";
import htmlFixtures from "../fixtures/mediawiki/html-containers.json";
import { normalizeText, structure } from "../helpers/mediawikiDom";
import { MEDIAWIKI_COMPARE_OPTIONS, prepare } from "../helpers/parse";

afterEach(cleanup);

function paragraphAndHeadingText(root: ParentNode): string[] {
  // 比较整段文本，保留相邻行内元素间的空格。
  return Array.from(root.querySelectorAll("p, h2"), (node) => normalizeText(node.textContent));
}

function preformattedText(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll("pre"), (node) => node.textContent);
}

function referenceNavigation(root: ParentNode): (string | null)[][] {
  return Array.from(
    root.querySelectorAll(
      "sup.reference, ol.references > li, sup.reference a, .mw-cite-backlink a",
    ),
    (node) => [node.localName, node.id, node.getAttribute("href")],
  );
}

function headingAnchorIds(root: ParentNode): string[] {
  return Array.from(
    root.querySelectorAll(
      ":is(h1, h2, h3, h4, h5, h6)[id], :is(h1, h2, h3, h4, h5, h6) > span[id]",
    ),
    (node) => node.id,
  );
}

describe.each([fixtures, htmlFixtures])("$generator ($lang) 渲染对照", (suite) => {
  it.each(Object.entries(suite.cases))("%s", (id, source) => {
    const expected = document.createElement("template");
    expected.innerHTML = readFileSync(
      new URL("../fixtures/mediawiki/expected/" + id + ".html", import.meta.url),
      "utf8",
    );

    const { container } = render(
      <WikitextView snapshot={prepare(source, MEDIAWIKI_COMPARE_OPTIONS)} />,
    );
    // React 可以用多个相邻文本节点表示同一段文本，HTML 解析会把它们合并。
    const view = container.firstElementChild!.cloneNode(true) as Element;
    view.normalize();
    expect(structure(view)).toEqual(structure(expected.content));
    expect(paragraphAndHeadingText(view)).toEqual(paragraphAndHeadingText(expected.content));
    expect(preformattedText(view)).toEqual(preformattedText(expected.content));
    expect(referenceNavigation(view)).toEqual(referenceNavigation(expected.content));
    if (id.startsWith("heading")) {
      expect(headingAnchorIds(view)).toEqual(headingAnchorIds(expected.content));
    }
  });
});
