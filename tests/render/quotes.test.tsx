import { describe, expect, it } from "vitest";
import { renderView } from "../helpers/parse";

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
