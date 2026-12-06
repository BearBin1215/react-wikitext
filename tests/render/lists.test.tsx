import { describe, expect, it } from "vitest";
import { configWithHtmlTags } from "../helpers/configs";
import { renderView as render, renderViewWithConfig } from "../helpers/parse";

describe("lists", () => {
  it("renders nested unordered and ordered lists with inline content", () => {
    const html = render("* a [[L]]\n** b\n*# c\n* d");
    expect(html).toContain('<ul class="wikitext-list wikitext-list--ul">');
    expect(html).toContain('<ol class="wikitext-list wikitext-list--ol">');
    expect(html).toContain("wikitext-link");
    expect(html.match(/<li /gu)).toHaveLength(4);
    expect(html).not.toContain("* a");
  });

  it("ends a list at a non-list line and starts a new list after it", () => {
    const html = render("* 甲\n续行\n* 乙");
    expect(html).toContain('<li class="wikitext-list__item">甲</li>');
    expect(html).toContain('<p class="wikitext-paragraph">续行</p>');
    expect(html).toContain('<li class="wikitext-list__item">乙</li>');
    expect(html.match(/wikitext-list--ul/gu)).toHaveLength(2);
    expect(html).not.toContain("甲 续行");
  });

  it("ends a definition list at a non-list line", () => {
    const html = render("; term\n续行\n: def");
    expect(html).toContain('<dt class="wikitext-list__item">term</dt>');
    expect(html).toContain('<p class="wikitext-paragraph">续行</p>');
    expect(html).toContain('<dd class="wikitext-list__item">def</dd>');
    expect(html.match(/wikitext-list--dl/gu)).toHaveLength(2);
  });

  it("renders definition lists and splits term from definition", () => {
    const html = render("; term : def\n: indented");
    expect(html).toContain('<dl class="wikitext-list wikitext-list--dl">');
    expect(html).toContain('<dt class="wikitext-list__item">term</dt>');
    expect(html).toContain('<dd class="wikitext-list__item">def</dd>');
    expect(html).toContain('<dd class="wikitext-list__item">indented</dd>');
  });

  it.each([
    [
      "; A\n:* a\n; B\n:* b",
      "<dl><dt>A</dt><dd><ul><li>a</li></ul></dd></dl><dl><dt>B</dt><dd><ul><li>b</li></ul></dd></dl>",
    ],
    [
      "; A\n;* a\n; B",
      "<dl><dt>A</dt></dl><dl><dt><ul><li>a</li></ul></dt></dl><dl><dt>B</dt></dl>",
    ],
    ["; A\n:: a\n; B", "<dl><dt>A</dt><dd><dl><dd>a</dd></dl></dd></dl><dl><dt>B</dt></dl>"],
    ["; A\n: a\n; B\n: b", "<dl><dt>A</dt><dd>a</dd><dt>B</dt><dd>b</dd></dl>"],
  ])("matches MediaWiki definition-list transitions: %s", (source, expected) => {
    const root = document.createElement("div");
    root.innerHTML = render(`<div>\n${source}</div>`);
    const container = root.querySelector(".wikitext-html-div")!;
    expect(container.innerHTML.replace(/ (?:class|data-node-id)="[^"]*"/gu, "")).toBe(expected);
  });

  it("splits definition terms at a top-level colon without requiring spaces", () => {
    const html = render(";name:Definition");
    expect(html).toContain('<dt class="wikitext-list__item">name</dt>');
    expect(html).toContain('<dd class="wikitext-list__item">Definition</dd>');
    expect(html).not.toContain("nameDefinition");
  });

  it("ignores definition colons inside URLs and HTML attributes", () => {
    const html = render(';http://example.com/ :definition\n\n; <span title="a:b">x</span> : def');
    expect(html).toContain('href="http://example.com/"');
    expect(html).toContain('<dd class="wikitext-list__item">definition</dd>');
    expect(html).toContain('<span title="a:b">x</span>');
    expect(html).toContain('<dd class="wikitext-list__item">def</dd>');
  });

  it("ends a list at a blank line and keeps the rest of the text token", () => {
    const html = render("* item\n\nparagraph\n\nsecond paragraph");
    expect(html.match(/<li /gu)).toHaveLength(1);
    expect(html).toContain('<p class="wikitext-paragraph">paragraph</p>');
    expect(html).toContain('<p class="wikitext-paragraph">second paragraph</p>');
  });

  it("keeps one list across comment-only lines", () => {
    const html = render("* a\n<!-- c -->\n* b");
    expect(html.match(/wikitext-list--ul/gu)).toHaveLength(1);
    expect(html.match(/<li /gu)).toHaveLength(2);
    expect(html).not.toContain("<!--");
  });

  it("keeps nested and definition lists across comment-only lines", () => {
    const nested = render("* a\n** b\n<!-- c -->\n** c");
    expect(nested.match(/wikitext-list--ul/gu)).toHaveLength(2);
    expect(nested.match(/<li /gu)).toHaveLength(3);
    const dl = render("; t1\n<!-- c -->\n; t2\n: d");
    expect(dl.match(/wikitext-list--dl/gu)).toHaveLength(1);
    expect(dl).toContain('<dt class="wikitext-list__item">t1</dt>');
    expect(dl).toContain('<dt class="wikitext-list__item">t2</dt>');
    expect(dl).toContain('<dd class="wikitext-list__item">d</dd>');
  });

  it("keeps a list across a comment before the marker on a following line", () => {
    const html = render("* a\n<!-- c -->* b");
    expect(html.match(/wikitext-list--ul/gu)).toHaveLength(1);
    expect(html.match(/<li /gu)).toHaveLength(2);
  });

  it("renders a list whose first marker follows a comment on the same line", () => {
    const html = render("<!-- c -->* a\n* b");
    expect(html.match(/wikitext-list--ul/gu)).toHaveLength(1);
    expect(html.match(/<li /gu)).toHaveLength(2);
  });

  it("ends a list at a blank or non-list line after a comment-only line", () => {
    const blank = render("* a\n<!-- c -->\n\n* b");
    expect(blank.match(/wikitext-list--ul/gu)).toHaveLength(2);
    const text = render("* a\n<!-- c -->\nplain\n* b");
    expect(text).toContain('<p class="wikitext-paragraph">plain</p>');
    expect(text.match(/wikitext-list--ul/gu)).toHaveLength(2);
  });

  it("ends a list at a heading", () => {
    const html = render("* item\n== Heading ==\ntext");
    expect(html).toContain('<h2 class="wikitext-heading"');
    expect(html).toContain("Heading");
  });

  it("renders nested lists inside the previous item", () => {
    const html = render("* parent\n** child");
    expect(html.indexOf('<li class="wikitext-list__item">parent')).toBeGreaterThan(-1);
    expect(
      html.indexOf(
        '<ul class="wikitext-list wikitext-list--ul"><li class="wikitext-list__item">child</li></ul>',
      ),
    ).toBeGreaterThan(html.indexOf("parent"));
  });

  it("ignores definition colons inside link text", () => {
    const html = render("; [[A : B|term]] : def");
    expect(html.match(/title="A : B"/gu)).toHaveLength(1);
    expect(html).toContain('<dd class="wikitext-list__item">def</dd>');
  });

  it("renders mixed nested lists and definition lists", () => {
    const html = render("; term : def\n: indent\n; term2\n: def2\n* a\n*# b\n*; term3 : def3");
    expect(html).toContain('<dl class="wikitext-list wikitext-list--dl">');
    expect(html).toContain('<dt class="wikitext-list__item">term</dt>');
    expect(html).toContain('<dd class="wikitext-list__item">def</dd>');
    expect(html).toContain('<dd class="wikitext-list__item">def2</dd>');
    expect(html).toContain('<ol class="wikitext-list wikitext-list--ol">');
    expect(html).toContain('<dd class="wikitext-list__item">def3</dd>');
    expect(html).not.toContain("*; term3");
  });

  it("ends a list before a table and keeps the table", () => {
    const html = render("* item\n{|\n| a\n|}");
    expect(html).toContain('<ul class="wikitext-list wikitext-list--ul">');
    expect(html).toContain('<table class="wikitext-table"');
    expect(html).not.toContain("* item");
  });

  it("renders a stray table-row line after a list as a paragraph", () => {
    const html = render("* item\n| stray");
    expect(html).toContain('<li class="wikitext-list__item">item</li>');
    expect(html).toContain('<p class="wikitext-paragraph">| stray</p>');
  });
});

describe("list item block HTML", () => {
  const scriptConfig = configWithHtmlTags(["script"]);

  it("renders same-line block HTML inside a list item", () => {
    const html = render("* item <div>block</div> tail");
    expect(html).toMatch(
      /item <div class="wikitext-html-block wikitext-html-div"[^>]*>block<\/div> tail<\/li>/u,
    );
    expect(html).not.toContain("wikitext-unknown");
  });

  it("renders same-line HTML tables inside a list item", () => {
    const html = render("* item <table><tr><td>a</td><td>b</td></tr></table> tail\n* next");
    expect(html).toContain('<table class="wikitext-html-block wikitext-html-table"');
    expect(html.match(/<td /gu)).toHaveLength(2);
    expect(html.match(/<li /gu)).toHaveLength(2);
    expect(html).not.toContain("wikitext-unknown");
  });

  it("keeps nested inline HTML inside the block child", () => {
    const html = render("* item <div><span>x</span></div>");
    expect(html).toMatch(
      /<div class="wikitext-html-block wikitext-html-div"[^>]*><span>x<\/span><\/div>/u,
    );
    expect(html).not.toContain("wikitext-unknown");
  });

  it("renders a non-list line after a list as its own paragraph and block HTML", () => {
    const html = render("* first\nsecond <div>block</div>");
    expect(html).toContain('<li class="wikitext-list__item">first</li>');
    expect(html).toContain('<p class="wikitext-paragraph">second</p>');
    expect(html).toMatch(/<div class="wikitext-html-block wikitext-html-div"[^>]*>block<\/div>/u);
  });

  it("keeps an unclosed block HTML tag on a list line unsupported", () => {
    const html = render("* item <div>");
    expect(html).toContain("Unsupported node: html");
    expect(html).not.toContain("wikitext-html-div");
  });

  it("does not let block HTML escape an unclosed banned tag", () => {
    const html = renderViewWithConfig("* a <script>secret <div>x</div>", scriptConfig);
    expect(html).toContain("Blocked HTML: script");
    expect(html).not.toContain("secret");
    expect(html).not.toContain("wikitext-html-div");
  });

  it("renders block HTML after a closed banned tag", () => {
    const html = renderViewWithConfig("* a <script>x</script> <div>ok</div>", scriptConfig);
    expect(html).toContain("Blocked HTML: script");
    expect(html).not.toContain(">x<");
    expect(html).toMatch(/<div class="wikitext-html-block wikitext-html-div"[^>]*>ok<\/div>/u);
  });

  it("keeps preformatted HTML on a list line", () => {
    const html = render("* item <pre>raw  x</pre>");
    expect(html).toContain('<pre class="wikitext-ext-pre"');
    expect(html).toContain("raw  x");
  });
});
