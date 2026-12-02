import { describe, expect, it } from "vitest";
import { renderView } from "../helpers/parse";

/** 提取段落并折叠空白，便于比较 `<br>` 的位置而不受行尾空白影响。 */
function paragraphs(source: string): string[] {
  const html = renderView(source);
  return [...html.matchAll(/<p class="wikitext-paragraph">([\s\S]*?)<\/p>/gu)].map((match) =>
    match[1]!.replace(/[ \t\n]+/gu, " ").trim(),
  );
}

describe("blank lines and line breaks", () => {
  it("renders a mixed document with MediaWiki br paragraphs", () => {
    expect(paragraphs("第一段\n\n第二段\n\n\n第三段\n\n\n\n第四段\n\n\n\n\n第五段")).toEqual([
      "第一段",
      "第二段",
      "<br/>第三段",
      "<br/>",
      "第四段",
      "<br/>",
      "<br/>第五段",
    ]);
  });

  it("follows the blank-line parity rule in the middle of a document", () => {
    expect(paragraphs("A\nB")).toEqual(["A B"]);
    expect(paragraphs("A\n\nB")).toEqual(["A", "B"]);
    expect(paragraphs("A\n\n\nB")).toEqual(["A", "<br/>B"]);
    expect(paragraphs("A\n\n\n\nB")).toEqual(["A", "<br/>", "B"]);
    expect(paragraphs("A\n\n\n\n\nB")).toEqual(["A", "<br/>", "<br/>B"]);
    expect(paragraphs("A\n\n\n\n\n\nB")).toEqual(["A", "<br/>", "<br/>", "B"]);
    expect(paragraphs("A\n\n\n\n\n\n\nB")).toEqual(["A", "<br/>", "<br/>", "<br/>B"]);
  });

  it("counts leading blank lines", () => {
    expect(paragraphs("\nA")).toEqual(["A"]);
    expect(paragraphs("\n\nA")).toEqual(["<br/>A"]);
    expect(paragraphs("\n\n\nA")).toEqual(["<br/>", "A"]);
  });

  it("counts trailing newlines at the end of the document", () => {
    expect(paragraphs("A\n")).toEqual(["A"]);
    expect(paragraphs("A\n\n")).toEqual(["A", "<br/>"]);
    expect(paragraphs("A\n\n\n")).toEqual(["A", "<br/>"]);
    expect(paragraphs("A\n\n\n\n")).toEqual(["A", "<br/>", "<br/>"]);
    expect(paragraphs("A\n\n\n\n\n")).toEqual(["A", "<br/>", "<br/>"]);
  });

  it("renders documents consisting only of newlines", () => {
    expect(paragraphs("\n")).toEqual(["<br/>"]);
    expect(paragraphs("\n\n")).toEqual(["<br/>"]);
    expect(paragraphs("\n\n\n")).toEqual(["<br/>", "<br/>"]);
    expect(paragraphs("\n\n\n\n")).toEqual(["<br/>", "<br/>"]);
  });

  it("treats whitespace-only lines as blank lines", () => {
    expect(paragraphs("A\n \n\nB")).toEqual(["A", "<br/>B"]);
    expect(paragraphs("A\n\t\nB")).toEqual(["A", "B"]);
    expect(paragraphs("A\n\n  ")).toEqual(["A", "<br/>"]);
  });

  it("eats comment-only lines like the preprocessor", () => {
    expect(paragraphs("A\n\n<!--c-->\n\nB")).toEqual(["A", "<br/>B"]);
    expect(paragraphs("A\n <!--c--> \nB")).toEqual(["A B"]);
    expect(paragraphs("<!--c-->\n\n\nA")).toEqual(["<br/>", "A"]);
    expect(paragraphs("A\n<!--c-->")).toEqual(["A"]);
    expect(renderView("A\n\n<!--c--><!--d-->\n\nB")).not.toContain("<!--");
  });

  it("treats category and behavior-switch lines as content or empty lines", () => {
    expect(paragraphs("A\n\n[[Category:X]]\n\n\nB")).toEqual(["A", "<br/>B"]);
    expect(paragraphs("A\n__NOTOC__\n\n\nB")).toEqual(["A", "<br/>", "B"]);
    expect(paragraphs("[[Category:X]]\n\n\nB")).toEqual(["<br/>B"]);
  });

  it("keeps heading trailing newlines out of paragraphs", () => {
    const html = renderView("== H ==\n\n\n\nB");
    expect(html).toContain('id="H"');
    expect(html).not.toContain("<br/>");
    expect(paragraphs("A\n\n\n\n== H ==")).toEqual(["A", "<br/>"]);
  });

  it("applies the rule around block-level structures", () => {
    expect(paragraphs("* a\n\n\nB")).toEqual(["<br/>B"]);
    expect(paragraphs("----\n\n\nB")).toEqual(["<br/>B"]);
    expect(paragraphs("<div>x\n</div>\n\n\nB")).toEqual(["<br/>B"]);
    expect(paragraphs("----\n")).toEqual([]);
  });

  it("attaches blank lines to the following inline node", () => {
    const [first, second] = paragraphs("A\n\n\n[[X]]");
    expect(first).toBe("A");
    expect(second).toContain("<br/>");
    expect(second).toContain("X");
  });
});
