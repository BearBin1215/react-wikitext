import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { flattenNodes } from "react-wikitext/ast";
import { WikitextView } from "react-wikitext/view";
import { compileWikitext } from "../helpers/expand";
import { expectStableHydration } from "../helpers/hydration";
import {
  MEDIAWIKI_COMPARE_OPTIONS,
  parse,
  prepare,
  renderView,
  renderViewWithConfig,
} from "../helpers/parse";
import { ZH_CONFIG } from "../helpers/configs";

describe("ambiguous runs of apostrophes", () => {
  it.each([
    ["'''x''", "'<i>x</i>"],
    ["''x'''", "<i>x'</i>"],
    ["l'''Enfer''", "l'<i>Enfer</i>"],
    ["''''x''", "''<i>x</i>"],
    ["'''a'''''b'''", "'<i>a</i><b>b</b>"],
    ["'''x''' and y'''z''", "<b>x</b> and y'<i>z</i>"],
    ["one'''a''' c<!--x-->'''d''", "one<b>a</b> c'<i>d</i>"],
    ["word'''a''' 中'''z''", "word'<i>a<b> 中</b>z</i>"],
    ["a '''x''' word'''z''", "a <b>x'<i> word</i></b><i>z</i>"],
    ["x '''a '''b '''c''", "x '<i>a <b>b </b>c</i>"],
  ])("selects the literal apostrophe in %s", (source, expected) => {
    expect(renderView(source)).toContain("<p>" + expected.replaceAll("'", "&#x27;") + "</p>");
  });

  it("retains the precise source range of the literal apostrophe", () => {
    const doc = parse("l'''Enfer''");
    const run = doc.syntax!.children[1]!;
    expect(run.range).toEqual([1, 4]);
    expect(run.props).toMatchObject({ bold: true, italic: false });
    const literal = flattenNodes(doc.ast).find(
      (node) => node.type === "text" && node.value === "'",
    );
    expect(literal?.origin).toMatchObject({ start: 1, end: 2, syntaxId: run.id });
  });

  it.each([
    ["'''x''\n''y'''", "&#x27;<i>x</i> <i>y&#x27;</i>"],
    [" '''x''\n ''y'''", "&#x27;<i>x</i>\n<i>y&#x27;</i>"],
    ["<poem>'''x''\n''y'''</poem>", "&#x27;<i>x</i><br/>\n<i>y&#x27;</i>"],
    ["[[A|'''x\ny'']]", "&#x27;<i>x y</i></a>"],
    ["'''x'' [[A|'''y'']]", "&#x27;<i>y</i></a>"],
    ["'''x<!--\n-->''", "&#x27;<i>x</i>"],
    ["'''x<br>y''", "&#x27;<i>x<br/>y</i>"],
    ["'''x'' <nowiki>'''</nowiki>", "&#x27;<i>x</i> &#x27;&#x27;&#x27;"],
    ["* '''x''", "&#x27;<i>x</i></li>"],
    ["* '''x''' now'''z''", "<b>x&#x27;<i> now</i></b><i>z</i></li>"],
    [" x'''a''' b'''d''", "x&#x27;<i>a<b> b</b>d</i>"],
    ["== '''x'' ==", "&#x27;<i>x</i></h2>"],
    ["== '''x''' now'''z'' ==", "<b>x&#x27;<i> now</i></b><i>z</i></h2>"],
    ["<ref>'''x''</ref><references/>", "&#x27;<i>x</i></span>"],
  ])("uses the surrounding container's quote boundaries in %s", (source, expected) => {
    expect(renderView(source, {}, MEDIAWIKI_COMPARE_OPTIONS)).toContain(expected);
  });

  it("keeps quote boundaries inside language conversion protection", () => {
    expect(renderViewWithConfig("-{'''x}-''", ZH_CONFIG, {}, MEDIAWIKI_COMPARE_OPTIONS)).toContain(
      "&#x27;<i>x</i>",
    );
  });
});

describe("formatting across inline boundaries", () => {
  it.each([
    ["'<!--c-->'x''", "<i>x</i>"],
    ["'<!--\n-->'x''", "<i>x</i>"],
    ["'__NOTOC__'x''", "<i>x</i>"],
    ["'\n'x''", "&#x27; &#x27;x<i></i>"],
    ["''<!--c-->''x''", "&#x27;&#x27;<i>x</i>"],
    ["'<nowiki/>'x''", "&#x27;&#x27;x<i></i>"],
    ["''x<b>y''z</b>t", "<i>x<b>y</b></i><b>z</b>t"],
    ["<span>''x</span>y''", "<span><i>x</i></span><i>y</i>"],
    ["'''x [https://e.test label'']", "&#x27;<i>x <a>label</a></i>"],
    ["''a[https://e.test a''<!--x-->]b''", "<i>a<a>a</a></i>b<i></i>"],
    ["''[https://e.test x'' y]", "<a><i>x</i> y</a>"],
    ["''a [[A|x'']] b''", "<i>a <a>x<i></i></a> b</i>"],
    ["[https://e.test ''x] y''", "<a><i>x</i></a><i> y</i>"],
  ])("resolves the visible quote runs in %s", (source, expected) => {
    const html = renderView(source, {}, MEDIAWIKI_COMPARE_OPTIONS);
    expect(html.replace(/<(span|a) [^>]*>/gu, "<$1>")).toContain("<p>" + expected + "</p>");
  });

  it("combines apostrophes from the page and an expanded template", async () => {
    const { snapshot } = await compileWikitext("'{{Mark}}x''", {
      templates: { "Template:Mark": "'" },
    });
    expect(snapshot.ast.children).toMatchObject([
      {
        type: "paragraph",
        children: [{ type: "emphasis", children: [{ type: "text", value: "x" }] }],
      },
    ]);
  });

  it("keeps a separate source range for each surviving literal apostrophe", () => {
    const { ast } = parse("'<!--x-->'<!--y-->''x''");
    expect(
      flattenNodes(ast).filter((node) => node.type === "text" && node.value === "'"),
    ).toMatchObject([{ origin: { start: 0, end: 1 } }, { origin: { start: 9, end: 10 } }]);
  });

  it("resolves a link once when the surrounding format ends midway through its label", async () => {
    const calls: string[] = [];
    const snapshot = prepare("<div>before\n* ''x [https://e.test label'' y] tail\n</div>", {
      resolveLink({ target }) {
        calls.push(target);
        return { href: target };
      },
    });
    const view = <WikitextView snapshot={snapshot} />;
    const root = document.createElement("div");
    root.innerHTML = renderToString(view);
    const link = root.querySelector("li > a")!;
    expect(link.getAttribute("href")).toBe("https://e.test/");
    expect(link.innerHTML).toBe("<i>label</i> y");
    expect(link.previousElementSibling?.outerHTML).toBe("<i>x </i>");
    expect(link.nextSibling?.textContent).toBe(" tail");
    await expectStableHydration(root, view, "div, ul, li, a, i");
    expect(calls).toEqual(["https://e.test"]);
  });
});

describe("quote state per line", () => {
  it("ends italic and bold state at a newline", () => {
    const italic = renderView("''a\nb''");
    expect(italic).toContain("<i>a</i>");
    expect(italic).toContain("b<i></i>");
    expect(italic).not.toContain("<i>a b</i>");

    const bold = renderView("'''a\nb'''");
    expect(bold).toContain("<b>a</b>");
    expect(bold).toContain("b<b></b>");
    expect(bold).not.toContain("<b>a b</b>");
  });

  it("auto-closes an open quote at the end of the line", () => {
    const html = renderView("''a\nb");
    expect(html).toContain("<i>a</i>");
    expect(html).not.toContain("<i>a b</i>");
    expect(html).not.toContain("<i>b");
    expect(renderView("a''")).toContain("a<i></i>");
    expect(renderView("''")).toContain("<i></i>");
  });

  it("resets quote state in every preformatted line", () => {
    const html = renderView(" ''a\n b''");
    expect(html).toContain("<pre");
    expect(html).toContain("<i>a</i>");
    expect(html).toContain("<i></i>");
    expect(html).not.toContain("<i>a b</i>");
  });

  it("nests independent toggles like MediaWiki", () => {
    expect(renderView("''a'''b''''")).toContain("<i>a<b>b&#x27;</b></i>");
    expect(renderView("''a'''b''")).toContain("<i>a<b>b</b></i>");
  });

  it("decides five-quote nesting by the closing run", () => {
    expect(renderView("'''''abc'''''")).toContain("<i><b>abc</b></i>");
    expect(renderView("'''''abc''")).toContain("<b><i>abc</i></b>");
    expect(renderView("'''''abc")).toContain("<b><i>abc</i></b>");
  });

  it("wraps inline HTML inside the open quote state", () => {
    expect(renderView("''<span>a</span>b''")).toMatch(/<i><span[^>]*>a<\/span>b<\/i>/u);
    expect(renderView("''a<br>b''")).toContain("<i>a<br/>b</i>");
  });

  it("resets quotes per line inside source HTML", () => {
    const html = renderView("<b>''a\nb''</b>");
    expect(html).toContain("<b><i>a</i>");
    expect(html).toContain("b<i></i></b>");
  });

  it("keeps quote state across newlines inside internal link labels", () => {
    expect(renderView("[[A|''x\ny'']]")).toMatch(/<i>x\s+y<\/i>/u);
    expect(renderView("[[A|''x\ny]]")).toMatch(/<i>x\s+y<\/i>/u);
  });
});
