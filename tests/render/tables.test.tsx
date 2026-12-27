import { describe, expect, it } from "vitest";
import { getSourceText, toPlainText } from "react-wikitext/ast";
import { parse, renderView as render } from "../helpers/parse";

describe("tables", () => {
  it("retains interstitial content and source positions in the semantic table", () => {
    const source = "{|\nBefore [[Page|label]]\n| A\n|-\nAfter\n| B\n|}";
    const parsed = parse(source);
    const table = parsed.ast.children.find((node) => node.type === "table")!;
    const before = table.children.filter((node) => node.type !== "tableRow");
    expect(before.map(toPlainText).join("")).toMatch(/Before label\s+After/u);
    const link = before.find((node) => node.type === "link")!;
    expect(getSourceText(parsed, link)).toBe("[[Page|label]]");
  });

  it("sanitizes HTML moved before a table and preserves template placeholders", () => {
    const html = render('{|\n{{Content}}<span onclick="bad()">safe</span>\n| Cell\n|}');
    expect(html).toContain("wikitext-template");
    expect(html).toContain("safe");
    expect(html).not.toContain("onclick");
    expect(html.indexOf("wikitext-template")).toBeLessThan(html.indexOf("<table"));
  });

  it.each(["{|\n|}", "{|\n|+ Caption\n|}"])(
    "omits source positions from generated empty rows and cells: %s",
    (source) => {
      const parsed = parse(source);
      const table = parsed.ast.children.find((node) => node.type === "table")!;
      const row = table.children.find((node) => node.type === "tableRow")!;
      expect(row.origin).toBeUndefined();
      expect(row.children[0]!.origin).toBeUndefined();
    },
  );

  it("renders caption, implicit header row, and explicit rows", () => {
    const html = render('{| class="wikitable"\n|+ Caption\n! H1 !! H2\n|-\n| a || b\n|}');
    expect(html).toContain('<table class="wikitable"');
    expect(html).toContain("<caption>Caption</caption>");
    expect(html.match(/<tr>/gu)).toHaveLength(2);
    expect(html).toContain('<th scope="col">H1</th>');
    expect(html).toContain("<td>a</td>");
  });

  it("renders a bare table with a native tbody", () => {
    const html = render("{|\n| a\n|}");
    expect(html).toContain("<table ");
    expect(html).toContain("<tbody>");
  });

  it("sanitizes table and cell attributes", () => {
    const html = render(
      '{|\n|-\n! scope="col" colspan="2" | H\n|-\n| style="color:red" class="cell" | a\n|}',
    );
    expect(html).toContain('scope="col"');
    expect(html).toMatch(/colspan="2"/iu);
    expect(html).toContain('class="cell"');
    expect(html).toContain("color:red");
  });

  it("preserves MediaWiki-compatible layout attributes", () => {
    const html = render(
      '{| border="1" align="center" cellpadding="2" cellspacing="3"\n|-\n| align="right" valign="top" bgcolor="#eee" width="10" nowrap data-sort-value="v" colspan="2" | x\n|}',
    );
    expect(html).toContain('border="1"');
    expect(html).toContain('align="center"');
    expect(html).toMatch(/cellpadding="2"/iu);
    expect(html).toMatch(/cellspacing="3"/iu);
    expect(html).toContain('align="right"');
    expect(html).toContain('valign="top"');
    expect(html).toContain('bgcolor="#eee"');
    expect(html).toContain('width="10"');
    expect(html).toContain('nowrap=""');
    expect(html).toContain('data-sort-value="v"');
  });

  it("renders inline content inside cells", () => {
    const html = render("{|\n|-\n| [[A|label]]\n|}");
    expect(html).toContain("<td>");
    expect(html).toContain('<span class="wikitext-link" title="A"');
    expect(html).toContain("label");
  });

  it("routes only surviving links when nested attributes absorb the closing brackets", () => {
    const targets: string[] = [];
    const html = render(
      "{|\n| [[A|a || b\n{|\n| x]] | [[B|z]]\n|}\nc\n|}",
      {},
      {
        resolveLink: ({ target }) => {
          targets.push(target);
          return { href: "/" + target };
        },
      },
    );
    expect(targets).toEqual(["B"]);
    expect(html).toContain("<td>[[A|a</td>");
    expect(html).toContain('href="/B"');
  });

  it("keeps multiple cells on one line separate", () => {
    const html = render("{|\n|-\n| a || b || c\n|}");
    expect(html.match(/<td\b/gu)).toHaveLength(3);
  });

  it("does not copy cell attributes onto implicit rows", () => {
    const html = render('{|\n! scope="col" | H\n|-\n| a\n|}');
    expect(html).not.toMatch(/<tr[^>]*scope=/u);
    expect(html).toContain('scope="col"');
  });

  it("promotes captions found inside a row", () => {
    const html = render("{|\n|-\n| a\n|+ cap\n|}");
    expect(html).toContain("<caption>cap</caption>");
    expect(html).not.toContain(">cap</td>");
  });

  it("renders block content inside cells", () => {
    const html = render("{|\n| cell\n* item\n* item2\n|}");
    expect(html).toContain("<td>cell <ul");
    expect(html).toContain("<ul>");
    expect(html.match(/<li\b/gu)).toHaveLength(2);
    expect(html).not.toContain("* item");
  });

  it("keeps the first cell line bare and wraps continuation lines in paragraphs", () => {
    const html = render("{|\n| 第一行\n续行一\n续行二\n|}");
    expect(html).toContain("<td>第一行 <p>续行一 续行二</p></td>");
  });

  it("splits cell continuation lines into paragraphs at blank lines", () => {
    const html = render("{|\n| a\nb\n\nc\n|}");
    expect(html).toContain("<td>a <p>b</p><p>c</p></td>");
  });

  it("wraps only continuation lines of a header cell", () => {
    const html = render("{|\n! 标题行\n续行\n|}");
    expect(html).toContain('<th scope="col">标题行 <p>续行</p></th>');
  });

  it("starts continuation paragraphs after a blank first line", () => {
    const html = render("{|\n|\n续行\n|}");
    expect(html).toContain("<td><p>续行</p></td>");
  });

  it("keeps caption continuation inline without paragraphs", () => {
    const html = render("{|\n|+ 说明\n续行\n|-\n| a\n|}");
    expect(html).toContain("<caption>说明 续行</caption>");
    expect(html).not.toContain("<caption><p");
  });

  it("keeps '||' on a continuation line inside the same cell", () => {
    const html = render("{|\n| a\ncont || b\n|}");
    expect(html.match(/<td\b/gu)).toHaveLength(1);
    expect(html).toContain("<td>a <p>cont || b</p></td>");
  });

  it("keeps same-line text bare around a block on the cell first line", () => {
    const html = render("{|\n| 文字 <div>块</div> 后续\n|}");
    expect(html).toContain("<td>文字<div ");
    expect(html).toContain(">块</div>后续</td>");
    expect(html).not.toMatch(/<p\b/u);
  });

  it("keeps text around a block on a continuation line bare", () => {
    const html = render("{|\n| a\nb <div>x</div> c\n|}");
    expect(html).toContain("<td>a b<div ");
    expect(html).toContain(">x</div>c</td>");
    expect(html).not.toMatch(/<p\b/u);
  });

  it("wraps continuation lines after a block line in paragraphs", () => {
    const html = render("{|\n| a\nb <div>x</div> c\nd\n|}");
    expect(html).toContain("<td>a b<div ");
    expect(html).toContain(">x</div>c<p>d</p></td>");
  });

  it("keeps surrounding text bare when a block follows a paragraph line", () => {
    const html = render("{|\n| a\nb\nc <div>x</div> d\ne\n|}");
    expect(html).toContain("<td>a <p>b</p>c<div ");
    expect(html).toContain(">x</div>d<p>e</p></td>");
  });

  it("keeps bare runs merged across consecutive block lines", () => {
    const html = render("{|\n| a\nb <div>x</div> c\nd <div>y</div> e\nf\n|}");
    expect(html).toContain("<td>a b<div ");
    expect(html).toContain(">x</div>c d<div ");
    expect(html).toContain(">y</div>e<p>f</p></td>");
  });

  it("keeps blockquote content in paragraphs on a bare cell line", () => {
    const html = render("{|\n| a\nb <blockquote>x</blockquote> c\nd\n|}");
    expect(html).toContain("<td>a b<blockquote ");
    expect(html).toContain("><p>x</p></blockquote>c<p>d</p></td>");
  });

  it("keeps a blocked tag pair inline on the cell first line", () => {
    const html = render("{|\n| a<script>x</script>b\n|}");
    expect(html).toContain("<td>a&lt;script&gt;x&lt;/script&gt;b</td>");
    expect(html).not.toMatch(/<p\b/u);
  });

  it("does not let a cell list consume the next cell", () => {
    const html = render("{|\n| list\n* a\n| b\n|}");
    expect(html.match(/<li\b/gu)).toHaveLength(1);
    expect(html).toContain("<td>b</td>");
  });

  it.each([
    ["[[A|a {| b]] || c", "a {| b</span></td><td>c"],
    ["[[A|a || {| b]]", "a</span></td><td>b"],
    ["[[A|a || class=x | {| b]]", 'a</span></td><td class="x">{| b'],
  ])("keeps literal table markers in link labels in %j", (row, content) => {
    const html = render("{|\n| " + row + "\n|}");
    expect(html).toContain('title="A"');
    expect(html).toContain(">" + content + "</td>");
  });

  it("keeps literal markers in a nested table from affecting either table", () => {
    const html = render("{|\n| outer\n{|\n|-\n| class=x | a {| b || class=y | {|}\n|}\n|}");
    expect(html.match(/<table /gu)).toHaveLength(2);
    expect(html).toContain('class="x">a {| b</td><td class="y">{|}</td>');
  });

  it.each([
    "{|\n| a\n| {|\n| inner\n|}\n|}",
    "{|\n| {|<!-- |} -->\n| inner\n|}\n|}",
    "{|\n|-\n| class=x | {|\n| inner\n|}\n|}",
    "{|\n| a\n{|\n| inner\n|}",
    "{|\n|-\n{|\n| inner",
  ])("degrades flattened or unclosed nested tables in %j", (source) => {
    const html = render(source);
    expect(html).toContain("Nested table not supported");
    expect(html).not.toContain("<table ");
    expect(html).toContain("| inner");
  });

  it("renders nested HTML tables", () => {
    const html = render("<table><tr><td><table><tr><td>inner</td></tr></table></td></tr></table>");
    expect(html.match(/<table /gu)).toHaveLength(2);
    expect(html).toContain("inner");
  });

  it("pads ragged rows with filler cells", () => {
    const html = render("{|\n| A\n|-\n| B || C\n|}");
    expect(html).toContain('<td>A</td><td class="wikitext-table__cell--filler"></td>');
    expect(html.match(/wikitext-table__cell--filler/gu)).toHaveLength(1);
  });

  it("clamps rowspan to the remaining rows", () => {
    const html = render('{|\n| rowspan="5" | A || B\n|-\n| C\n|}');
    expect(html).toMatch(/rowspan="2"/iu);
    expect(html).not.toMatch(/rowspan="5"/iu);
    expect(html).not.toContain("wikitext-table__cell--filler");
  });

  it("clamps colspan to the free run before an occupied column", () => {
    const html = render(
      '{|\n| rowspan="2" | A\n| rowspan="2" | B\n| C\n| rowspan="3" | D\n|-\n| colspan="3" | X\n|}',
    );
    expect(html).toMatch(/colspan="1"/iu);
    expect(html).not.toMatch(/colspan="3"/iu);
    expect(html).toMatch(/rowspan="2"/iu);
    expect(html).not.toContain("wikitext-table__cell--filler");
  });

  it("keeps a spanned table rectangular without adding gaps", () => {
    const html = render(
      '{|\n! colspan="6" | Shopping\n|-\n| rowspan="2" | A || B || C || D || colspan="2" | E\n|-\n| F || colspan="2" | G || H || I\n|}',
    );
    expect(html).toMatch(/colspan="6"/iu);
    expect(html).toMatch(/rowspan="2"/iu);
    expect(html).not.toContain("wikitext-table__cell--filler");
  });

  it("fills free columns around a rowspan from an earlier row", () => {
    const html = render('{|\n| A || X || rowspan="2" | B\n|-\n| C\n|}');
    expect(html).toContain('<td>C</td><td class="wikitext-table__cell--filler"></td>');
  });

  it("pads ragged HTML table rows", () => {
    const html = render("<table><tr><td>A</td></tr><tr><td>B</td><td>C</td></tr></table>");
    expect(html).toContain('<td class="wikitext-table__cell--filler"></td>');
    expect(html.match(/wikitext-table__cell--filler/gu)).toHaveLength(1);
  });
});
