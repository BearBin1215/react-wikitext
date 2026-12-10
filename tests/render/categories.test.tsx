import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { restoreWikitextRenderSnapshot, serializeWikitextRenderSnapshot } from "@/hast";
import { WikitextView } from "@/view";
import { prepare, renderView } from "../helpers/parse";

function categoryFooter(html: string): string {
  const start = html.indexOf('class="catlinks wikitext-categories"');
  return start < 0 ? "" : html.slice(start);
}

describe("category footer", () => {
  it("renders categories at the bottom without entering the body", () => {
    const html = renderView(
      "before [[Category:Alpha]] after\n[[Category:Beta|Sort key]]\n[[分类:中文]]",
    );
    const footer = categoryFooter(html);
    expect(footer).not.toBe("");
    const dom = new JSDOM(html);
    expect(dom.window.document.body.textContent).toContain("Categories:");
    expect(footer).toContain('id="catlinks"');
    expect(footer).toContain('id="mw-normal-catlinks"');
    expect(footer).toContain('data-mw="interface"');
    expect(footer).toContain('title="Category:Alpha"');
    expect(footer).toContain('title="Category:Beta"');
    expect(footer).toContain('title="Category:中文"');
    expect(footer).toContain(">Alpha<");
    expect(footer).toContain(">Beta<");
    expect(footer).toContain(">中文<");
    expect(footer).not.toContain("Sort key");
    const paragraph = dom.window.document.querySelector("p.wikitext-paragraph");
    expect(paragraph?.textContent).toContain("before");
    expect(paragraph?.textContent).toContain("after");
    expect(dom.window.document.querySelectorAll(".wikitext-categories__item")).toHaveLength(3);
  });

  it("does not render categories from unexpanded template parameters", () => {
    const html = renderView("{{T|[[Category:Hidden]]}}");
    expect(html).not.toContain("catlinks");
  });

  it("uses labels for the footer heading", () => {
    const html = renderView("[[Category:Alpha]]", {}, { labels: { categories: "分类" } });
    expect(new JSDOM(html).window.document.body.textContent).toContain("分类:");
  });

  it("resolves the footer label and category items through resolveLink", () => {
    const html = renderView(
      "[[Category:Alpha]]",
      {},
      { resolveLink: (request) => ({ href: `/wiki/${request.target}` }) },
    );
    expect(html).toContain(
      '<a class="wikitext-categories__label" title="Special:Categories" href="/wiki/Special:Categories">',
    );
    expect(html).toContain(
      '<a class="wikitext-link wikitext-categories__link" title="Category:Alpha" href="/wiki/Category:Alpha">',
    );
  });

  it("normalizes category titles and labels", () => {
    const html = renderView(
      "[[category:foo__bar]]",
      {},
      { resolveLink: (request) => ({ href: `/wiki/${request.target}` }) },
    );
    expect(html).toContain('title="Category:Foo bar"');
    expect(html).toContain(">Foo bar<");
  });

  it("keeps the footer after serializing and restoring the render document", () => {
    const prepared = prepare("[[Category:Alpha]]", { headingIdStrategy: "mediawiki" });
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    const html = renderToStaticMarkup(<WikitextView snapshot={restored} idPrefix="" />);
    expect(categoryFooter(html)).toContain('title="Category:Alpha"');
    expect(categoryFooter(html)).toContain('id="catlinks"');
    expect(categoryFooter(html)).toContain('id="mw-normal-catlinks"');
    expect(categoryFooter(html)).toContain('data-mw="interface"');
  });

  it("strips the newlines before a category link without breaking surrounding structures", () => {
    // MediaWiki 删除分类链接左侧的 `\n\s*`：列表不被打断，缩进行也不进入预格式化。
    const list = renderView("* a\n[[Category:X]]\n* b");
    expect(list.match(/class="wikitext-list wikitext-list--ul"/gu)).toHaveLength(1);
    expect(list.match(/class="wikitext-list__item"/gu)).toHaveLength(2);

    const indented = renderView("a\n   [[Category:X]]\nb");
    expect(indented).not.toContain("wikitext-pre");
    expect(indented).toContain("a b");
  });
});
