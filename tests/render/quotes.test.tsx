import { describe, expect, it } from "vitest";
import { flattenNodes } from "react-wikitext/ast";
import { MEDIAWIKI_COMPARE_OPTIONS, parse, renderView } from "../helpers/parse";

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
    ["-{'''x}-''", "&#x27;<i>x</i>"],
    ["* '''x''", "&#x27;<i>x</i></li>"],
    ["* '''x''' now'''z''", "<b>x&#x27;<i> now</i></b><i>z</i></li>"],
    [" x'''a''' b'''d''", "x&#x27;<i>a<b> b</b>d</i>"],
    ["== '''x'' ==", "&#x27;<i>x</i></h2>"],
    ["== '''x''' now'''z'' ==", "<b>x&#x27;<i> now</i></b><i>z</i></h2>"],
    ["<ref>'''x''</ref><references/>", "&#x27;<i>x</i></span>"],
  ])("uses the surrounding container's quote boundaries in %s", (source, expected) => {
    expect(renderView(source, {}, MEDIAWIKI_COMPARE_OPTIONS)).toContain(expected);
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
