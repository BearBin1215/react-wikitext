import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { WikitextFile, WikitextRoot } from "react-wikitext/ast";
import { prepareWikitext } from "react-wikitext/hast";
import { flattenNodes, getFileParameters } from "react-wikitext/query";
import { decodeLinkTarget } from "@/core/url";
import { WikitextView } from "react-wikitext/view";
import { createWikiparser } from "react-wikitext/parse";
import fixtures from "../fixtures/mediawiki/cases.json";
import htmlFixtures from "../fixtures/mediawiki/html-containers.json";
import { checkEvidence, checkSuites, type Evidence } from "../fixtures/mediawiki/recording";
import { compileWikitext } from "../helpers/expand";
import { ZH_CONFIG } from "../helpers/configs";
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

function contentLinks(root: ParentNode) {
  const links = root.querySelectorAll("a[href]:not(.reference a, .mw-cite-backlink a)");
  return Array.from(links, (link) => {
    const label = normalizeText(link.textContent);
    const href = link.getAttribute("href")!;
    const url = new URL(href, "https://example.invalid");
    // 站点红链指向编辑页，测试宿主通过 /wiki/ 路由到同一个页名。
    if (link.classList.contains("new")) {
      return { label, page: url.searchParams.get("title")?.replaceAll("_", " ") };
    }
    if (href.startsWith("/wiki/")) {
      return { label, page: decodeURIComponent(href.slice("/wiki/".length)).replaceAll("_", " ") };
    }
    return { label, url: url.href };
  });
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
  const tocs = view.querySelectorAll(".toc");
  const expected = marker ? headingTargets(site) : [];
  expect(tocs).toHaveLength(expected.length ? 1 : 0);
  if (!marker) return;
  expect(headingTargets(view)).toEqual(expected);
  // 站点可能为标记单独生成一个无文字的外链。核对续段目标后只保留标记，避免引入空焦点。
  const wrapper = marker.parentElement;
  if (wrapper?.matches("a.external.text[href]") && wrapper.childNodes.length === 1) {
    const next = wrapper.nextElementSibling?.querySelector("a.external.text[href]");
    expect(next?.getAttribute("href")).toBe(wrapper.getAttribute("href"));
    wrapper.replaceWith(marker);
  }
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
  if (expected.categories) {
    const marker = '<meta property="mw:PageProp/toc" />';
    const categories = nodes
      .filter((node) => node.type === "category")
      .map((node) => ({
        category: node.target.replace(/^Category:/u, ""),
        sortkey: node.sortKey ?? "",
        hiddenToc: !!node.hiddenToc,
      }));
    expect(categories).toEqual(
      expected.categories.map(({ category, sortkey }) => ({
        category,
        sortkey: sortkey.replace(marker, ""),
        hiddenToc: sortkey.includes(marker),
      })),
    );
  }
  if (!expected.images) return [];
  const files = nodes.filter((node) => node.type === "file");
  expect(new Set(files.map((file) => file.name))).toEqual(new Set(expected.images));
  return files;
}

// 缺失媒体的站点错误提示与库的未授权占位文案各自独立，比较文件身份、说明页及外围结构。
function checkMissingFiles(view: Element, site: ParentNode, files: readonly WikitextFile[]) {
  const broken = site.querySelectorAll("a:has(.mw-broken-media)");
  const placeholders = view.querySelectorAll(".wikitext-file--placeholder a.mw-file-description");
  expect(broken).toHaveLength(files.length);
  expect(placeholders).toHaveLength(files.length);
  expect(view.querySelector("img")).toBeNull();
  for (const [i, file] of files.entries()) {
    const { name, alt } = getFileParameters(file);
    const link = broken[i]!;
    const placeholder = placeholders[i]!;
    expect(link.getAttribute("href")).toBe("/w/index.php/File:" + name);
    expect(link.textContent).toBe(alt ?? "File:" + name.replaceAll("_", " "));
    expect(placeholder.getAttribute("href")).toBe("/wiki/" + encodeURIComponent("File:" + name));
    expect(placeholder.textContent).toContain(name);
    link.remove();
    placeholder.remove();
  }
}

checkSuites(fixtures, htmlFixtures.cases);
const checks: Record<string, string[]> = fixtures.checks;

describe.each([
  fixtures,
  // 历史组未记录站点页名，Demo 仅用于本地回放。
  { ...htmlFixtures, pageName: "Demo" },
])("$generator ($lang) 渲染对照", (suite) => {
  const config = suite.lang === "zh" ? ZH_CONFIG : undefined;
  const parser = createWikiparser({ config });
  it.each(Object.entries(suite.cases))("%s", async (id, source) => {
    const expected = document.createElement("template");
    expected.innerHTML = readExpected(id + ".html");
    const fields = checks[id];
    const evidence = fields
      ? checkEvidence(id, fields, JSON.parse(readExpected(id + ".json")))
      : {};
    const options = { pageName: suite.pageName };
    const compilation =
      evidence.expanded === undefined
        ? undefined
        : await compileWikitext(source, { ...options, parser });
    if (compilation) {
      expect(compilation.status).toBe("complete");
      expect(compilation.snapshot.source).toBe(evidence.expanded);
    }
    const parsed = compilation?.snapshot ?? parse(source, { ...options, config });
    const files = fields ? checkTargets(parsed.ast, evidence) : [];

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
    if (files.length) checkMissingFiles(view, expected.content, files);
    checkToc(view, expected.content);
    view.normalize();
    expect(contentLinks(view)).toEqual(contentLinks(expected.content));
    expect(structure(view)).toEqual(structure(expected.content));
    expect(paragraphAndHeadingText(view)).toEqual(paragraphAndHeadingText(expected.content));
    expect(preformattedText(view)).toEqual(preformattedText(expected.content));
    expect(referenceNavigation(view)).toEqual(referenceNavigation(expected.content));
    expect(headingAnchorIds(view)).toEqual(headingAnchorIds(expected.content));
  });
});
