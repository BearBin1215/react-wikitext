import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ParserConfig } from "react-wikitext/configs";
import {
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import { flattenNodes, getSourceText } from "react-wikitext/ast";
import { configWithHtmlTags } from "../helpers/configs";
import { expectStableHydration } from "../helpers/hydration";
import fixtures from "../fixtures/mediawiki/cases.json";
import {
  parse,
  prepare,
  renderedParagraphs,
  renderView,
  renderViewWithConfig,
} from "../helpers/parse";

function render(source: string, config?: ParserConfig): string {
  return config ? renderViewWithConfig(source, config) : renderView(source);
}

describe("inline HTML pairing", () => {
  it.each(["b", "i", "strong", "em", "code", "small", "big", "s", "u", "font"])(
    "reconstructs <%s> in each paragraph up to its closing tag",
    (tag) => {
      expect(renderedParagraphs(`<${tag}>A\n\nB</${tag}>C`)).toEqual([
        `<${tag}>A</${tag}>`,
        `<${tag}>B</${tag}>C`,
      ]);
      expect(renderedParagraphs(`<${tag}>A\nB</${tag}>`)).toEqual([`<${tag}>A B</${tag}>`]);
    },
  );

  it.each(["span", "sup", "sub"])("leaves <%s> in the first paragraph", (tag) => {
    expect(renderedParagraphs(`<${tag}>A\n\nB</${tag}>`)).toEqual([`<${tag}>A</${tag}>`, "B"]);
  });

  it("keeps nested formatting, attributes and local source ranges across paragraph breaks", async () => {
    const source = '<b class="x"><span><i>A\n\nB</i></span>C\n\n</b>D';
    const snapshot = prepare(source);
    const second = snapshot.ast.children[1];
    expect(second && getSourceText(snapshot, second)).toBe("B</i></span>C");
    const view = <WikitextView snapshot={snapshot} />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(view);
    expect(Array.from(container.querySelectorAll("p"), (p) => p.innerHTML)).toEqual([
      '<b class="x"><span><i>A</i></span></b>',
      '<b class="x"><i>B</i>C</b>',
      "D",
    ]);
    await expectStableHydration(container, view, "p, b, i");
  });

  it("carries formatting over extra blank lines without carrying wiki quotes", () => {
    expect(renderedParagraphs("<b>''A\n\n\n\nB</b>\n\nC")).toEqual([
      "<b><i>A</i></b>",
      "<b><br/></b>",
      "<b>B</b>",
      "C",
    ]);
  });

  it("keeps at most three matching formatting elements after a paragraph break", () => {
    const root = document.createElement("div");
    root.innerHTML = render("<b><b><b><b>A\n\nB</b>C</b>D</b>E</b>F");
    expect(root.querySelectorAll("p")).toHaveLength(2);
    expect(root.querySelector("p + p")?.innerHTML).toBe("<b><b><b>B</b>C</b>D</b>EF");
  });

  it("keeps explicit formatting on both sides of an empty reference line", () => {
    expect(renderedParagraphs("<b>A\n<references/>\nB</b>C")).toEqual(["<b>A</b>", "<b>B</b>C"]);
  });

  it.each([
    "<div><b>A\n\nB</b>\nC</div>",
    "<div>\n<b>A\n\nB</b></div>C",
    "<blockquote>\n<b>A\n\nB</b></blockquote>C",
    "<b>A\n\nB</b>\n* C\nD",
    "<b>A\n\nB</b>\n<div>C</div>\nD",
  ])("limits reconstructed formatting to its own content in %j", (source) => {
    const root = document.createElement("div");
    root.innerHTML = render(source);
    expect(Array.from(root.querySelectorAll("b"), (node) => node.textContent)).toEqual(["A", "B"]);
  });

  it("pairs inline tags into real elements", () => {
    const html = render("<b>bold</b> and <i>italic</i>");
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain("<i>italic</i>");
  });

  it("reconstructs formatting after interleaved closing tags", async () => {
    const source = "<b><i>x</b>y</i>";
    const view = <WikitextView snapshot={prepare(source)} />;
    const root = document.createElement("div");
    root.innerHTML = renderToString(view);
    const paragraph = root.querySelector(".wikitext-view > p")!;
    expect(Array.from(paragraph.children, (node) => node.localName)).toEqual(["b", "i"]);
    expect(paragraph.children[0]?.querySelector("i")?.textContent).toBe("x");
    expect(paragraph.children[1]?.textContent).toBe("y");
    await expectStableHydration(root, view, "b, i");
  });

  it("auto-closes unclosed inline tags at the block boundary", () => {
    const html = render("<b>unclosed");
    expect(html).toContain("<b>unclosed</b>");
  });

  it("renders void tags without children", () => {
    const html = render("a<br>b<wbr>c");
    expect(html).toContain("<br/>");
    expect(html).toContain("<wbr/>");
  });

  it("keeps whitelisted attributes and safe style declarations, drops events and ids", () => {
    const html = render(
      '<span class="a b" title="a&amp;b" dir="rtl" style="color:red;position:fixed;background-image:url(https://example.com/x.png)" onclick="x" id="q">x</span>',
    );
    expect(html).toContain('class="a b"');
    expect(html).toContain('title="a&amp;b"');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("color:red");
    expect(html).not.toContain("position");
    expect(html).not.toContain("url(");
    expect(html).not.toContain("onclick=");
    expect(html).not.toContain('id="q"');
    expect(html).toContain(">x</span>");
  });

  it("keeps presentational list and font attributes like MediaWiki", () => {
    const list = render('<ol start="5" type="A" reversed><li value="3" type="i">a</li></ol>');
    expect(list).toContain('start="5"');
    expect(list).toContain('type="A"');
    expect(list).toContain('reversed=""');
    expect(list).toContain('value="3"');
    expect(list).toContain('type="i"');

    const font = render('<font color="red" size="5" face="Arial">x</font>');
    expect(font).toContain('<font color="red" size="5" face="Arial">x</font>');
  });

  it("drops presentational attributes on tags outside the allowlist", () => {
    const html = render('<span start="5" value="3">x</span>');
    expect(html).not.toContain("start=");
    expect(html).not.toContain("value=");
  });

  it("preserves meta and link tags as escaped text", () => {
    const source = '<meta name="x"><link rel="stylesheet" href="x">text';
    const root = document.createElement("div");
    root.innerHTML = render(source);
    expect(root.querySelector("meta, link")).toBeNull();
    expect(root.textContent).toBe(source);
  });

  it("renders unknown configured tags as source cards instead of elements", () => {
    const html = render("<tt>code</tt>");
    expect(html).not.toContain("<tt>");
    expect(html).toContain("Unsupported node: html");
    expect(html).toContain("code");
  });
});

describe("block HTML pairing", () => {
  it("preserves explicit empty paragraphs and their attributes", () => {
    const html = render('<p class="empty" title="label"></p><p>Visible</p>');
    expect(html).toContain('title="label"');
    const root = document.createElement("div");
    root.innerHTML = html;
    expect(root.querySelectorAll("p")).toHaveLength(2);
    expect(root.querySelector("p.empty")?.textContent).toBe("");
  });

  it("keeps self-closing elements from consuming the rest of their parent", () => {
    const root = document.createElement("div");
    root.innerHTML = render("<div><p/>After</div><table><tr><td/><td>Cell</td></tr></table>");
    expect(root.querySelector(".wikitext-view > div")?.textContent).toBe("After");
    expect(Array.from(root.querySelectorAll("td"), (node) => node.textContent)).toEqual([
      "",
      "Cell",
    ]);
  });

  it.each([
    ["html-optional-paragraph-container", "p", ["First", "Second"]],
    ["html-optional-paragraph-references-filled", "p", ["Before[1]", "After"]],
    [
      "html-optional-list-nested",
      "li",
      ["OuterInner oneInner two", "Inner one", "Inner two", "Last"],
    ],
    ["html-optional-definitions", "dt, dd", ["Term", "Meaning", "Next", "Other"]],
    ["html-optional-table-rows", "th, td", ["One", "Two", "First", "Second"]],
    ["html-optional-table-parent-close", "td > p", ["Middle"]],
  ] as const)(
    "hydrates restored %s without replacing server nodes",
    async (id, selector, texts) => {
      const snapshot = prepare(fixtures.cases[id]);
      const container = document.createElement("div");
      container.innerHTML = renderToString(<WikitextView snapshot={snapshot} />);
      expect(Array.from(container.querySelectorAll(selector), (node) => node.textContent)).toEqual(
        texts,
      );
      const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
      await expectStableHydration(container, <WikitextView snapshot={restored} />, selector);
    },
  );

  it("keeps source positions when HTML siblings close implicitly", () => {
    const source = "<ul><li>First<li>Second</ul>";
    const snapshot = parse(source);
    const texts: string[] = [];
    for (const node of flattenNodes(snapshot.ast)) {
      if (node.type === "text" && node.origin) {
        expect(getSourceText(snapshot, node)).toBe(node.value);
        expect(node.origin.sourceId).toBe(snapshot.ast.origin?.sourceId);
        texts.push(node.value);
      }
    }
    expect(texts).toEqual(["First", "Second"]);
    expect(snapshot.syntax?.children.filter((node) => node.type === "html")).toHaveLength(4);
  });

  it("keeps pre source linked to its opening syntax node", () => {
    const snapshot = parse("<pre>A\n\n</pre>");
    const pre = snapshot.syntax?.children.find(
      (node) => node.type === "ext" && node.props.name === "pre" && node.props.closing !== true,
    );
    const extension = snapshot.ast.children.find(
      (node) => node.type === "extension" && node.name === "pre",
    );
    expect(extension?.origin?.syntaxId).toBe(pre?.id);
    expect(extension).toMatchObject({ type: "extension", name: "pre", raw: "A\n\n" });
  });

  it("maps retained HTML container whitespace to its source range", () => {
    const snapshot = parse("<div>A\n  </div>");
    const texts = flattenNodes(snapshot.ast).filter((node) => node.type === "text");
    expect(texts.map((node) => node.value)).toContain("\n");
    expect(texts.map((node) => node.value)).toContain("  ");
    for (const node of texts) {
      expect(getSourceText(snapshot, node)).toBe(node.value);
    }
  });

  it("keeps implied end tags inside banned content from closing a visible list item", () => {
    const config = configWithHtmlTags(["script"]);
    const html = render("<ul><li>Before<script><li>secret</ul></script>After<li>Last</ul>", config);
    const root = document.createElement("div");
    root.innerHTML = html;
    expect(Array.from(root.querySelectorAll("ul > li"), (node) => node.textContent)).toEqual([
      "BeforeBlocked HTML: scriptAfter",
      "Last",
    ]);
    expect(html).not.toContain("secret");
    expect(root.querySelector("script")).toBeNull();
  });

  it("wraps blockquote text content in a paragraph like MediaWiki", () => {
    const html = render("<blockquote>quoted</blockquote>");
    expect(html).toContain("<blockquote ");
    expect(html).toContain("<p>quoted</p></blockquote>");
  });

  it.each([
    ["<div>A\n</div>", "div", "A\n"],
    ["<div>A\n  </div>", "div", "A\n  "],
    ["<div>A\n\n</div>", "div", "A\n"],
    ["<blockquote>A\n</blockquote>", "blockquote", "A\n"],
    ["<blockquote>A\n  </blockquote>", "blockquote", "A\n  "],
    ["<blockquote>A\n\n</blockquote>", "blockquote", "A\n"],
    ["<div>A\n", "div", "A\n"],
    ["<div>A\n  ", "div", "A\n"],
    ["<blockquote>A\n", "blockquote", "A\n"],
    ["<blockquote>A\n  ", "blockquote", "A\n"],
  ] as const)("preserves MediaWiki container tail whitespace for %j", (source, tag, text) => {
    const root = document.createElement("div");
    root.innerHTML = render(source);
    expect(root.querySelector(tag)?.textContent).toBe(text);
  });
  it("renders block div and nested paragraph without wrapping paragraphs twice", () => {
    const html = render('<div class="box"><p>para <b>b</b></p></div>');
    expect(html).toContain('<div class="box"');
    expect(html).toContain("<p ");
    expect(html).toContain("<b>b</b>");
    expect(html.match(/<p /gu)).toHaveLength(1);
  });

  it("renders block tables with rows and cells", () => {
    const html = render('<table><tr><td class="c">a</td><td>b</td></tr></table>');
    expect(html).toContain("<table ");
    expect(html).toContain("<tr ");
    expect(html).toContain('<td class="c"');
    expect(html.match(/<td\b/gu)).toHaveLength(2);
  });

  it("hydrates native tables with implicit row groups without replacing the server nodes", async () => {
    const source = [
      "<table>",
      "<tr><td>A</td></tr>",
      "<tr><td>B</td></tr>",
      "<caption>Caption</caption>",
      "<tr><td><table><tr><td>C</td></tr></table></td></tr>",
      "</table>",
    ].join("\n");
    const view = <WikitextView snapshot={prepare(source)} />;
    const container = document.createElement("div");
    const html = renderToString(view);
    expect(html.match(/<tbody>/gu)).toHaveLength(3);
    container.innerHTML = html;
    const table = container.querySelector("table");
    expect(Array.from(table?.children ?? [], (node) => node.tagName)).toEqual([
      "TBODY",
      "CAPTION",
      "TBODY",
    ]);
    await expectStableHydration(container, view, "table, tbody, tr, td");
  });

  it.each([
    ["missing row", "<table><td>A</td></table>", false],
    ["orphan text", "<table>orphan<tr><td>A</td></tr></table>", true],
  ] as const)(
    "hydrates HTML tables with %s after browser parsing without replacing nodes",
    async (_name, source, hasOrphanText) => {
      const view = <WikitextView snapshot={prepare(source)} />;
      const container = document.createElement("div");
      container.innerHTML = renderToString(view);
      const article = container.querySelector(".wikitext-view")!;
      const table = article.querySelector("table")!;
      expect(Array.from(table.querySelectorAll("tr > td"), (node) => node.textContent)).toEqual([
        "A",
      ]);
      expect(Array.from(table.children, (node) => node.localName)).toEqual(["tbody"]);
      if (hasOrphanText) {
        expect(article.firstChild?.nodeType).toBe(Node.TEXT_NODE);
        expect(article.firstChild?.textContent).toBe("orphan");
      }
      await expectStableHydration(container, view, "table, tbody, tr, td");
    },
  );

  it("hydrates restored HTML paragraphs without replacing the server nodes", async () => {
    const snapshot = prepare(
      "<div>first\nsecond\nlast</div>\n<table><tr><td>a\nb\nc</td></tr></table>",
    );
    const container = document.createElement("div");
    container.innerHTML = renderToString(<WikitextView snapshot={snapshot} />);
    expect(Array.from(container.querySelectorAll("p"), (node) => node.textContent)).toEqual([
      "second",
      "b",
    ]);
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
    await expectStableHydration(container, <WikitextView snapshot={restored} />, "p");
  });

  it.each(["text", "one\n\ntwo"])("keeps an unclosed container through EOF: %s", (content) => {
    const root = document.createElement("div");
    root.innerHTML = render(`before\n<div>${content}`);
    expect(root.querySelector(".wikitext-view")?.lastElementChild?.tagName).toBe("DIV");
    expect(root.querySelector(".wikitext-view > div")?.textContent?.replace(/\s+/gu, " ")).toBe(
      content.replace(/\s+/gu, " "),
    );
    expect(root.querySelectorAll(".wikitext-view > p")).toHaveLength(1);
  });

  it.each([
    ["heading", "== h ==", ".mw-heading > h2"],
    ["list", "* a\n* b", "ul"],
    ["definition list", "; term : definition", "dl"],
    ["table", "{|\n|a||b\n|}", "table"],
    ["horizontal rule", "----", "hr"],
  ])("keeps a wiki %s inside its HTML container", (_name, content, selector) => {
    const root = document.createElement("div");
    root.innerHTML = render(`<div class="box">\n${content}\n</div>\nafter`);
    expect(root.querySelector(`.box > ${selector}`)).not.toBeNull();
    expect(root.querySelector(".wikitext-unknown")).toBeNull();
    expect(root.querySelector(".wikitext-view > p")?.textContent).toBe("after");
  });

  it("pairs nested containers across wiki structures", () => {
    const root = document.createElement("div");
    root.innerHTML = render(
      '<div class="outer">\n== H ==\n<div class="inner">\n* item\n</div>\n----\n</div>',
    );
    expect(root.querySelector(".outer > .mw-heading > h2")).not.toBeNull();
    expect(root.querySelector(".outer > .inner > ul > li")?.textContent).toBe("item");
    expect(root.querySelector(".outer > hr")).not.toBeNull();
    expect(root.querySelector(".wikitext-unknown")).toBeNull();
  });

  it("keeps banned content suppressed across wiki structures", () => {
    const config = configWithHtmlTags(["script"]);
    const html = render("<script>secret\n== hidden ==\n* hidden\n</script>visible", config);
    expect(html).toContain("Blocked HTML: script");
    expect(html).toContain("visible");
    expect(html).not.toContain("secret");
    expect(html).not.toContain("hidden");
    expect(html).not.toContain("wikitext-unknown");
  });

  it("skips banned tag content and self-closing tags", () => {
    const config = configWithHtmlTags(["script"]);
    const html = render("== <script>leak</script>After ==\n\n== <script/>Tail ==", config);
    expect(html).not.toContain(">leak");
    expect(html).toContain("Blocked HTML: script");
    expect(html).toContain("After");
    expect(html).toContain("Tail");
  });

  it("keeps block HTML out of paragraphs", () => {
    const html = render("before\n<div>inside</div>\nafter");
    expect(html).toContain("<p>before</p>");
    expect(html).toContain("<p>after</p>");
    expect(html).not.toMatch(/<p[^>]*><div/gu);
  });

  it("keeps text around a nested block bare in a block container", () => {
    const html = render("<div>\na\nb <div>x</div> c\nd\n</div>");
    expect(html).toContain("<p>a</p>");
    expect(html).toContain("b<div ");
    expect(html).toContain(">x</div>c<p>d\n</p>");
  });

  it("keeps paragraphs around nested blocks inside blockquote", () => {
    const html = render("<blockquote>\na\nb <div>x</div> c\nd\n</blockquote>");
    expect(html).toContain("<p>b</p>");
    expect(html).toContain("<p>c</p>");
  });

  it("drops banned tags as a pair when configured", () => {
    const config = configWithHtmlTags(["script", "iframe"]);
    const html = render('<script>alert(1)</script>\n<iframe src="x"></iframe>\nvisible', config);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<iframe");
    expect(html).toContain("Blocked HTML: script");
    expect(html).toContain("Blocked HTML: iframe");
    expect(html).toContain("visible");
  });
});

describe("line-based paragraph breaks around block HTML", () => {
  it.each([
    ["<div>@</div>", ".wikitext-view > div", 0],
    ["<center>@</center>", "center", 0],
    ["<table><tr><td>@</td></tr></table>", "td", 0],
    ["<blockquote>@</blockquote>", "blockquote", 1],
    ["<ol><li>@</li></ol>", "li", 0],
    ["<dl><dt>@</dt></dl>", "dt", 0],
    ["<dl><dd>@</dd></dl>", "dd", 0],
  ] as const)("keeps boundary text separated in %s", (template, selector, paragraphs) => {
    for (const middle of [
      "",
      "<!--c-->\n",
      "<!--a\nb-->\n",
      "<references/>\n",
      "<references/><!--x-->\n",
      "<references/><references/>\n",
      " <references/> <references/>\n",
      "<!--x-->\n <references/>\n<!--y-->\n",
    ]) {
      const root = document.createElement("div");
      root.innerHTML = render(template.replace("@", `A\n${middle}B`));
      const container = root.querySelector(selector)!;
      expect(container.textContent.replace(/ +/gu, " "), middle).toBe("A B");
      expect(container.querySelectorAll("p"), middle).toHaveLength(paragraphs);
    }
  });

  it("distinguishes an empty reference line from a comment or a populated list", () => {
    expect(renderedParagraphs("<blockquote>A\n<!--c-->\n\nB</blockquote>")).toEqual(["A B"]);
    expect(renderedParagraphs("<blockquote>A\n<references/>\n\nB</blockquote>")).toEqual([
      "A",
      "<br/>",
      "B",
    ]);
    const root = document.createElement("div");
    root.innerHTML = render("<blockquote>A<ref>note</ref>\n<references/>\nB</blockquote>");
    expect(
      Array.from(root.querySelector("blockquote")!.children, (node) => node.localName),
    ).toEqual(["p", "div", "p"]);
    expect(root.querySelector(".reference-text")?.textContent).toBe("note");
  });

  it.each([
    ["<ol><li>@</li></ol>", "li"],
    ["<dl><dt>@</dt></dl>", "dt"],
    ["<dl><dd>@</dd></dl>", "dd"],
    ["X<ref>@</ref>Y\n<references/>", ".reference-text"],
    ["<blockquote>@</blockquote>", "blockquote"],
  ])("keeps the text around a nested wiki list in %s", async (template, selector) => {
    const view = <WikitextView snapshot={prepare(template.replace("@", "A\n* B\nC"))} />;
    const root = document.createElement("div");
    root.innerHTML = renderToString(view);
    const children = root.querySelector(selector)!.childNodes;
    expect(Array.from(children, (node) => [node.nodeName, node.textContent?.trim()])).toEqual([
      [selector === "blockquote" ? "P" : "#text", "A"],
      ["UL", "B"],
      [selector === "blockquote" ? "P" : "#text", "C"],
    ]);
    await expectStableHydration(root, view, `${selector} > ul`);
  });

  it("resumes ordinary paragraph handling after block HTML inside a list item", () => {
    const root = document.createElement("div");
    root.innerHTML = render("<ol><li>A\n<div>x</div>\nB\nC\nD</li></ol>");
    expect(
      Array.from(root.querySelector("li")!.childNodes, (node) => [
        node.nodeName,
        node.textContent?.trim(),
      ]),
    ).toEqual([
      ["#text", "A"],
      ["DIV", "x"],
      ["P", "B C"],
      ["#text", "D"],
    ]);
  });

  it("breaks the paragraph at the start of the line containing the block tag", () => {
    expect(renderedParagraphs("上一段文字\n前文<div>块</div>")).toEqual(["上一段文字", "前文"]);
    expect(render("上一段文字\n前文<div>块</div>")).toContain("<p>前文</p><div ");
  });

  it("keeps text after the block in its own paragraph and restarts the next line", () => {
    expect(renderedParagraphs("前文<div>块</div>后文\n接着")).toEqual(["前文", "后文", "接着"]);
    expect(renderedParagraphs("前文<div>块</div>后文\n接着\n续行")).toEqual([
      "前文",
      "后文",
      "接着 续行",
    ]);
  });

  it("leaves paragraphs without block tags merged across lines", () => {
    expect(renderedParagraphs("上一段文字\n前文<span>行内</span>后文")).toEqual([
      "上一段文字 前文<span>行内</span>后文",
    ]);
  });

  it("keeps blank-line parity around the break", () => {
    expect(renderedParagraphs("a\n\n\nb<div>x</div>")).toEqual(["a", "<br/>", "b"]);
    expect(renderedParagraphs("上一段文字\n前文<div>一</div>中间<div>二</div>")).toEqual([
      "上一段文字",
      "前文",
      "中间",
    ]);
  });

  it("breaks before a stray block closing tag and restarts the next line", () => {
    const html = render("上一段文字\n前文</div>后文\n接着");
    expect(html).toContain("<p>上一段文字</p>");
    expect(html).toContain("<p>接着</p>");
    expect(html.match(/<p>/gu)).toHaveLength(3);
  });

  it("continues bare text into a following line that also contains a block", () => {
    expect(renderedParagraphs("前文<div>x</div>后文\n再前文<div>y</div>")).toEqual([
      "前文",
      "后文 再前文",
    ]);
    expect(renderedParagraphs("前文<div>x</div>后文\n\n再前文<div>y</div>")).toEqual([
      "前文",
      "后文 再前文",
    ]);
    expect(render("前文<div>x</div>后文\n再前文<div>y</div>")).toContain("<p>后文 再前文</p><div ");
  });

  it("ends bare text before two blank lines or a plain line", () => {
    expect(renderedParagraphs("前文<div>x</div>后文\n\n\n再前文<div>y</div>")).toEqual([
      "前文",
      "后文",
      "<br/>",
      "再前文",
    ]);
    expect(renderedParagraphs("前文<div>x</div>后文\n再前文")).toEqual(["前文", "后文", "再前文"]);
  });

  it("continues bare text across a following stray closing tag", () => {
    const html = render("前文<div>x</div>后文\n再前文</div>后文2");
    // 未配对的闭合标签渲染为源码卡片；它不会断开所在段落。
    expect(html.match(/<p>/gu)).toHaveLength(2);
    expect(html).toMatch(/<p>后文[\s\S]*再前文[\s\S]*后文2<\/p>/u);
  });

  it("does not wrap a lone unclosed inline tag in an empty paragraph", () => {
    expect(renderedParagraphs("<u><div>x</div></u>")).toEqual([]);
    expect(renderedParagraphs("文字\n\n<u><div>x</div></u>")).toEqual(["文字"]);
    const snapshot = prepare("<u><div>x</div></u>");
    const div = snapshot.ast.children.find(
      (node) => node.type === "htmlElement" && node.tag === "div",
    );
    expect(renderToString(<WikitextView snapshot={snapshot} />)).toContain(
      `<div data-node-id="${div!.id}">x</div>`,
    );
  });
});
