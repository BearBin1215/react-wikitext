import { describe, expect, it } from "vitest";
import { getSourceText } from "react-wikitext/ast";
import { parse, renderedParagraphs, renderView } from "../helpers/parse";

describe("blank lines and line breaks", () => {
  it("keeps internal newlines but excludes paragraph separators from text and source ranges", () => {
    const source = "A\nB\n\nC";
    const snapshot = parse(source);
    expect(snapshot.ast.children.map((node) => getSourceText(snapshot, node))).toEqual([
      "A\nB",
      "C",
    ]);
    expect(renderView(source)).toContain("<p>A B</p><p>C</p>");
  });

  it("renders a mixed document with MediaWiki br paragraphs", () => {
    expect(
      renderedParagraphs("第一段\n\n第二段\n\n\n第三段\n\n\n\n第四段\n\n\n\n\n第五段"),
    ).toEqual(["第一段", "第二段", "<br/>第三段", "<br/>", "第四段", "<br/>", "<br/>第五段"]);
  });

  it("follows the blank-line parity rule in the middle of a document", () => {
    expect(renderedParagraphs("A\nB")).toEqual(["A B"]);
    expect(renderedParagraphs("A\n\nB")).toEqual(["A", "B"]);
    expect(renderedParagraphs("A\n\n\nB")).toEqual(["A", "<br/>B"]);
    expect(renderedParagraphs("A\n\n\n\nB")).toEqual(["A", "<br/>", "B"]);
    expect(renderedParagraphs("A\n\n\n\n\nB")).toEqual(["A", "<br/>", "<br/>B"]);
    expect(renderedParagraphs("A\n\n\n\n\n\nB")).toEqual(["A", "<br/>", "<br/>", "B"]);
    expect(renderedParagraphs("A\n\n\n\n\n\n\nB")).toEqual(["A", "<br/>", "<br/>", "<br/>B"]);
  });

  it("counts leading blank lines", () => {
    expect(renderedParagraphs("\nA")).toEqual(["A"]);
    expect(renderedParagraphs("\n\nA")).toEqual(["<br/>A"]);
    expect(renderedParagraphs("\n\n\nA")).toEqual(["<br/>", "A"]);
  });

  it("counts trailing newlines at the end of the document", () => {
    expect(renderedParagraphs("A\n")).toEqual(["A"]);
    expect(renderedParagraphs("A\n\n")).toEqual(["A", "<br/>"]);
    expect(renderedParagraphs("A\n\n\n")).toEqual(["A", "<br/>"]);
    expect(renderedParagraphs("A\n\n\n\n")).toEqual(["A", "<br/>", "<br/>"]);
    expect(renderedParagraphs("A\n\n\n\n\n")).toEqual(["A", "<br/>", "<br/>"]);
  });

  it.each([
    ["table end", "{|\n| A", "|}"],
    ["next cell", "{|\n| A", "| B\n|}"],
    ["next row", "{|\n| A", "|-\n| B\n|}"],
    ["caption", "{|\n| A", "|+ C\n|}"],
    ["HTML end tag", "<table><tr><td>A", "</td></tr></table>"],
  ])("keeps trailing blank paragraphs in the cell before %s", (_name, start, boundary) => {
    for (const [index, count] of [0, 0, 1, 1, 2].entries()) {
      const source = start + "\n".repeat(index + 1) + boundary;
      const container = document.createElement("div");
      container.innerHTML = renderView(source);
      const cell = container.querySelector("td")!;
      expect(cell.querySelectorAll(":scope > p > br:only-child"), source).toHaveLength(count);
      expect(container.querySelectorAll("p"), source).toHaveLength(count);
    }
  });

  it("finishes whitespace, comments and lists at the wiki cell boundary", () => {
    expect(renderedParagraphs("{|\n! A\n\n  \n|}")).toEqual(["<br/>"]);
    expect(renderedParagraphs("{|\n| A\n\n<!--x-->\n|}")).toEqual([]);
    expect(renderedParagraphs("{|\n| A\n* B\n\n\n|}")).toEqual(["<br/>"]);
  });

  it("renders documents consisting only of newlines", () => {
    expect(renderedParagraphs("\n")).toEqual(["<br/>"]);
    expect(renderedParagraphs("\n\n")).toEqual(["<br/>"]);
    expect(renderedParagraphs("\n\n\n")).toEqual(["<br/>", "<br/>"]);
    expect(renderedParagraphs("\n\n\n\n")).toEqual(["<br/>", "<br/>"]);
  });

  it("treats whitespace-only lines as blank lines", () => {
    expect(renderedParagraphs("A\n \n\nB")).toEqual(["A", "<br/>B"]);
    expect(renderedParagraphs("A\n\t\nB")).toEqual(["A", "B"]);
    expect(renderedParagraphs("A\n\n  ")).toEqual(["A", "<br/>"]);
  });

  it("keeps ideographic space as paragraph content", () => {
    // MediaWiki 的 trim() 只裁剪 ASCII 空白，U+3000 属于正文，仍生成段落。
    expect(renderView("\u3000")).toContain("<p>\u3000</p>");
    expect(renderView("A\n\u3000\nB")).toContain("\u3000");
  });

  it("eats comment-only lines like the preprocessor", () => {
    expect(renderView("A\n\n<!--c-->\nB")).toContain("<p>A</p><p>B</p>");
    expect(renderView("A\n<!--c-->\n\nB")).toContain("<p>A</p><p>B</p>");
    expect(renderedParagraphs("A\n\n<!--c-->\n\nB")).toEqual(["A", "<br/>B"]);
    expect(renderedParagraphs("A\n <!--c--> \nB")).toEqual(["A B"]);
    expect(renderedParagraphs("<!--c-->\n\n\nA")).toEqual(["<br/>", "A"]);
    expect(renderedParagraphs("A\n<!--c-->")).toEqual(["A"]);
    expect(renderView("A\n\n<!--c--><!--d-->\n\nB")).not.toContain("<!--");
  });

  it("strips the newlines before a category link and keeps behavior switches as empty lines", () => {
    // MediaWiki 在处理内部链接时删除分类链接左侧的 `\n\s*`，分类链接本身不产生输出。
    expect(renderedParagraphs("A\n\n[[Category:X]]\n\n\nB")).toEqual(["A", "<br/>B"]);
    expect(renderedParagraphs("A\n[[Category:X]]\nB")).toEqual(["A B"]);
    expect(renderedParagraphs("A\n\n\n[[Category:X]]")).toEqual(["A"]);
    expect(renderedParagraphs("A\n__NOTOC__\n\n\nB")).toEqual(["A", "<br/>", "B"]);
    expect(renderedParagraphs("[[Category:X]]\n\n\nB")).toEqual(["<br/>", "B"]);
  });

  it("keeps heading trailing newlines out of paragraphs", () => {
    const html = renderView("== H ==\n\n\n\nB");
    expect(html).toContain('id="H"');
    expect(html).not.toContain("<br/>");
    expect(renderedParagraphs("A\n\n\n\n== H ==")).toEqual(["A", "<br/>"]);
  });

  it("applies the rule around block-level structures", () => {
    expect(renderedParagraphs("* a\n\n\nB")).toEqual(["<br/>B"]);
    expect(renderedParagraphs("----\n\n\nB")).toEqual(["<br/>B"]);
    expect(renderedParagraphs("<div>x\n</div>\n\n\nB")).toEqual(["<br/>B"]);
    expect(renderedParagraphs("----\n")).toEqual([]);
  });

  it("attaches blank lines to the following inline node", () => {
    const [first, second] = renderedParagraphs("A\n\n\n[[X]]");
    expect(first).toBe("A");
    expect(second).toContain("<br/>");
    expect(second).toContain("X");
  });
});
