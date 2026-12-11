import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ParserConfig } from "@/configs";
import { restoreWikitextRenderSnapshot, serializeWikitextRenderSnapshot } from "@/hast";
import { WikitextView } from "@/view";
import { flattenNodes, getSourceText } from "@/ast";
import { configWithHtmlTags } from "../helpers/configs";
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
  it("pairs inline tags into real elements", () => {
    const html = render("<b>bold</b> and <i>italic</i>");
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain("<i>italic</i>");
  });

  it("auto-closes interleaved tags by nearest match", () => {
    const html = render("<b><i>x</b></i>");
    expect(html).toContain("<b><i>x</i></b>");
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

  it("drops meta and link tags", () => {
    const html = render('<meta name="x"><link rel="stylesheet" href="x">text');
    expect(html).not.toContain("<meta");
    expect(html).not.toContain("<link");
    expect(html).toContain("text");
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
    expect(root.querySelector(".wikitext-html-div")?.textContent).toBe("After");
    expect(Array.from(root.querySelectorAll("td"), (node) => node.textContent)).toEqual([
      "",
      "Cell",
    ]);
  });

  it.each([
    ["paragraphs", "<div><p>First<p>Second</div>", "p", ["First", "Second"]],
    [
      "paragraph references",
      "<p>Before<ref>Note</ref><references/>After",
      "p",
      ["Before[1]", "After"],
    ],
    [
      "nested lists",
      "<ul><li>Outer<ul><li>Inner one<li>Inner two</ul><li>Last</ul>",
      "li",
      ["OuterInner oneInner two", "Inner one", "Inner two", "Last"],
    ],
    [
      "definitions",
      "<dl><dt>Term<dd>Meaning<dt>Next<dd>Other</dl>",
      "dt, dd",
      ["Term", "Meaning", "Next", "Other"],
    ],
    [
      "table rows and cells",
      "<table><tr><th>One<th>Two<tr><td>First<td>Second</table>",
      "th, td",
      ["One", "Two", "First", "Second"],
    ],
    [
      "multiline cells closed by the table",
      "<table><tr><td>First\nMiddle\nLast</table>",
      "td > p",
      ["Middle"],
    ],
  ] as const)(
    "hydrates restored %s with omitted end tags without replacing server nodes",
    async (_name, source, selector, texts) => {
      const snapshot = prepare(source);
      const container = document.createElement("div");
      container.innerHTML = renderToString(<WikitextView snapshot={snapshot} />);
      const serverNodes = Array.from(container.querySelectorAll(selector));
      expect(serverNodes.map((node) => node.textContent)).toEqual(texts);
      const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
      const errors: unknown[] = [];
      let root: ReturnType<typeof hydrateRoot> | undefined;
      try {
        await act(async () => {
          root = hydrateRoot(container, <WikitextView snapshot={restored} />, {
            onRecoverableError: (error) => errors.push(error),
          });
        });
        expect(errors).toEqual([]);
        const clientNodes = Array.from(container.querySelectorAll(selector));
        expect(clientNodes).toHaveLength(serverNodes.length);
        clientNodes.forEach((node, index) => expect(node).toBe(serverNodes[index]));
      } finally {
        if (root) {
          await act(async () => root?.unmount());
        }
      }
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
    expect(html).toContain('<blockquote class="wikitext-html-block wikitext-html-blockquote"');
    expect(html).toContain('<p class="wikitext-paragraph">quoted</p></blockquote>');
  });
  it("renders block div and nested paragraph without wrapping paragraphs twice", () => {
    const html = render('<div class="box"><p>para <b>b</b></p></div>');
    expect(html).toContain('<div class="wikitext-html-block wikitext-html-div box"');
    expect(html).toContain('<p class="wikitext-html-block wikitext-html-p"');
    expect(html).toContain("<b>b</b>");
    expect(html.match(/<p /gu)).toHaveLength(1);
  });

  it("renders block tables with rows and cells", () => {
    const html = render('<table><tr><td class="c">a</td><td>b</td></tr></table>');
    expect(html).toContain('<table class="wikitext-html-block wikitext-html-table"');
    expect(html).toContain('<tr class="wikitext-html-block wikitext-html-tr"');
    expect(html).toContain('<td class="wikitext-html-block wikitext-html-td c"');
    expect(html.match(/<td /gu)).toHaveLength(2);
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
    const errors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, view, { onRecoverableError: (error) => errors.push(error) });
      });
      expect(errors).toEqual([]);
      expect(container.querySelector("table")).toBe(table);
    } finally {
      if (root) {
        await act(async () => root?.unmount());
      }
    }
  });

  it("hydrates restored HTML paragraphs without replacing the server nodes", async () => {
    const snapshot = prepare(
      "<div>first\nsecond\nlast</div>\n<table><tr><td>a\nb\nc</td></tr></table>",
    );
    const container = document.createElement("div");
    container.innerHTML = renderToString(<WikitextView snapshot={snapshot} />);
    const paragraphs = Array.from(container.querySelectorAll("p"));
    expect(paragraphs.map((node) => node.textContent)).toEqual(["second", "b"]);
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(snapshot));
    const errors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, <WikitextView snapshot={restored} />, {
          onRecoverableError: (error) => errors.push(error),
        });
      });
      expect(errors).toEqual([]);
      Array.from(container.querySelectorAll("p")).forEach((node, index) => {
        expect(node).toBe(paragraphs[index]);
      });
    } finally {
      if (root) {
        await act(async () => root?.unmount());
      }
    }
  });

  it.each(["text", "one\n\ntwo"])("keeps an unclosed container through EOF: %s", (content) => {
    const root = document.createElement("div");
    root.innerHTML = render(`before\n<div>${content}`);
    expect(root.querySelector(".wikitext-view")?.lastElementChild?.tagName).toBe("DIV");
    expect(root.querySelector(".wikitext-html-div")?.textContent?.replace(/\s+/gu, " ")).toBe(
      content.replace(/\s+/gu, " "),
    );
    expect(root.querySelectorAll(".wikitext-view > .wikitext-paragraph")).toHaveLength(1);
  });

  it.each([
    ["heading", "== h ==", "h2"],
    ["list", "* a\n* b", "ul"],
    ["definition list", "; term : definition", "dl"],
    ["table", "{|\n|a||b\n|}", "table"],
    ["horizontal rule", "----", "hr"],
  ])("keeps a wiki %s inside its HTML container", (_name, content, selector) => {
    const root = document.createElement("div");
    root.innerHTML = render(`<div class="box">\n${content}\n</div>\nafter`);
    expect(root.querySelector(`.box > ${selector}`)).not.toBeNull();
    expect(root.querySelector(".wikitext-unknown")).toBeNull();
    expect(root.querySelector(".wikitext-view > .wikitext-paragraph")?.textContent).toBe("after");
  });

  it("pairs nested containers across wiki structures", () => {
    const root = document.createElement("div");
    root.innerHTML = render(
      '<div class="outer">\n== H ==\n<div class="inner">\n* item\n</div>\n----\n</div>',
    );
    expect(root.querySelector(".outer > h2")).not.toBeNull();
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
    expect(html).toContain('<p class="wikitext-paragraph">before</p>');
    expect(html).toContain('<p class="wikitext-paragraph">after</p>');
    expect(html).not.toMatch(/<p[^>]*><div/gu);
  });

  it("keeps text around a nested block bare in a block container", () => {
    const html = render("<div>\na\nb <div>x</div> c\nd\n</div>");
    expect(html).toContain('<p class="wikitext-paragraph">a</p>');
    expect(html).toContain('b<div class="wikitext-html-block wikitext-html-div"');
    expect(html).toContain('>x</div>c<p class="wikitext-paragraph">d</p>');
  });

  it("keeps paragraphs around nested blocks inside blockquote", () => {
    const html = render("<blockquote>\na\nb <div>x</div> c\nd\n</blockquote>");
    expect(html).toContain('<p class="wikitext-paragraph">b</p>');
    expect(html).toContain('<p class="wikitext-paragraph">c</p>');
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
  it("breaks the paragraph at the start of the line containing the block tag", () => {
    expect(renderedParagraphs("上一段文字\n前文<div>块</div>")).toEqual(["上一段文字", "前文"]);
    expect(render("上一段文字\n前文<div>块</div>")).toContain(
      '<p class="wikitext-paragraph">前文</p><div class="wikitext-html-block wikitext-html-div"',
    );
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
    expect(html).toContain('<p class="wikitext-paragraph">上一段文字</p>');
    expect(html).toContain('<p class="wikitext-paragraph">接着</p>');
    expect(html.match(/<p class="wikitext-paragraph">/gu)).toHaveLength(3);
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
    expect(render("前文<div>x</div>后文\n再前文<div>y</div>")).toContain(
      '<p class="wikitext-paragraph">后文 再前文</p><div class="wikitext-html-block wikitext-html-div"',
    );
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
    expect(html.match(/<p class="wikitext-paragraph">/gu)).toHaveLength(2);
    expect(html).toMatch(/<p class="wikitext-paragraph">后文[\s\S]*再前文[\s\S]*后文2<\/p>/u);
  });

  it("does not wrap a lone unclosed inline tag in an empty paragraph", () => {
    expect(renderedParagraphs("<u><div>x</div></u>")).toEqual([]);
    expect(renderedParagraphs("文字\n\n<u><div>x</div></u>")).toEqual(["文字"]);
    expect(render("<u><div>x</div></u>")).toContain('<div class="wikitext-html-block');
  });
});
