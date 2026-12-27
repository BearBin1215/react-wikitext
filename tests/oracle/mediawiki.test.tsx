import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { flattenNodes, type WikitextRoot } from "react-wikitext/ast";
import { prepareWikitext } from "react-wikitext/hast";
import { decodeLinkTarget } from "@/core/url";
import { WikitextView } from "react-wikitext/view";
import fixtures from "../fixtures/mediawiki/cases.json";
import htmlFixtures from "../fixtures/mediawiki/html-containers.json";
import { checkEvidence, checkSuites, type Evidence } from "../fixtures/mediawiki/recording";
import { compileWikitext } from "../helpers/expand";
import { normalizeText, structure } from "../helpers/mediawikiDom";
import { MEDIAWIKI_COMPARE_OPTIONS, parse } from "../helpers/parse";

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

function readExpected(file: string) {
  return readFileSync(new URL("../fixtures/mediawiki/expected/" + file, import.meta.url), "utf8");
}

function headingTargets(root: ParentNode) {
  return Array.from(root.querySelectorAll(".mw-heading > [id]"), (heading) => "#" + heading.id);
}

// Vector 2022 在没有章节时也保留显式目录标记。此时只比较标记两侧的段落。
function checkToc(view: Element, site: ParentNode) {
  const marker = site.querySelector('meta[property="mw:PageProp/toc"]');
  if (!marker) return;
  const expected = headingTargets(site);
  expect(headingTargets(view)).toEqual(expected);
  const tocs = view.querySelectorAll(".toc");
  expect(tocs).toHaveLength(expected.length ? 1 : 0);
  const toc = tocs[0];
  if (!toc) return marker.remove();
  const links = Array.from(toc.querySelectorAll("a"), (link) =>
    decodeLinkTarget(link.getAttribute("href") ?? ""),
  );
  expect(links).toEqual(expected);
  toc.replaceWith(marker.cloneNode());
}

function checkTargets(ast: WikitextRoot, expected: Evidence) {
  const nodes = flattenNodes(ast);
  if (expected.links) {
    const pages = nodes.flatMap((node) =>
      node.type === "link" && node.kind === "internal" && node.page ? [node.page] : [],
    );
    expect(new Set(pages)).toEqual(new Set(expected.links));
  }
  if (expected.images) {
    const files = nodes.flatMap((node) => (node.type === "file" ? [node.name] : []));
    expect(new Set(files)).toEqual(new Set(expected.images));
  }
  if (expected.categories) {
    const categories = nodes
      .filter((node) => node.type === "category")
      .map((node) => ({
        category: node.target.replace(/^Category:/u, ""),
        sortkey: node.sortKey ?? "",
      }));
    expect(categories).toEqual(expected.categories);
  }
}

// 缺失媒体的站点错误提示与库的未授权占位文案各自独立，比较文件身份、说明页及外围结构。
function checkMissingFile(view: Element, site: ParentNode, file: string) {
  const broken = site.querySelector("a:has(.mw-broken-media)");
  const placeholder = view.querySelector(".wikitext-file--placeholder a.mw-file-description");
  expect(broken?.getAttribute("href")).toBe("/w/index.php/File:" + file);
  expect(placeholder?.getAttribute("href")).toBe("/wiki/" + encodeURIComponent("File:" + file));
  expect(placeholder?.textContent).toContain(file);
  expect(view.querySelector("img")).toBeNull();
  broken?.remove();
  placeholder?.remove();
}

checkSuites(fixtures, htmlFixtures.cases);
const checks: Record<string, string[]> = fixtures.checks;

describe.each([
  fixtures,
  // 历史组未记录站点页名，Demo 仅用于本地回放。
  { ...htmlFixtures, pageName: "Demo" },
])("$generator ($lang) 渲染对照", (suite) => {
  it.each(Object.entries(suite.cases))("%s", async (id, source) => {
    const expected = document.createElement("template");
    expected.innerHTML = readExpected(id + ".html");
    const fields = checks[id];
    const evidence = fields
      ? checkEvidence(id, fields, JSON.parse(readExpected(id + ".json")))
      : {};
    const options = { pageName: suite.pageName };
    const compilation =
      evidence.expanded === undefined ? undefined : await compileWikitext(source, options);
    if (compilation) {
      expect(compilation.status).toBe("complete");
      expect(compilation.snapshot.source).toBe(evidence.expanded);
    }
    const parsed = compilation?.snapshot ?? parse(source, options);
    if (fields) checkTargets(parsed.ast, evidence);

    const { container } = render(
      <WikitextView snapshot={prepareWikitext(parsed, MEDIAWIKI_COMPARE_OPTIONS)} />,
    );
    // React 可以用多个相邻文本节点表示同一段文本，HTML 解析会把它们合并。
    const view = container.firstElementChild!.cloneNode(true) as Element;
    if (evidence.categories?.length) {
      // action=parse 的 text 属性只含正文，分类底栏单独核对。
      const footer = view.querySelector(":scope > .catlinks");
      expect(Array.from(footer!.querySelectorAll("li"), (item) => item.textContent)).toEqual(
        evidence.categories.map(({ category }) => category.replaceAll("_", " ")),
      );
      footer!.remove();
    }
    if (id === "file-missing") checkMissingFile(view, expected.content, evidence.images![0]!);
    checkToc(view, expected.content);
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
