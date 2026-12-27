import { describe, expect, it } from "vitest";
import { decodeRawText, decodeText, splitTextLines } from "@/parser/normalize/text";

describe("splitTextLines", () => {
  it("splits on newlines and keeps source starts", () => {
    expect(splitTextLines("a\n\nb", 0)).toEqual([
      { text: "a", start: 0, hasNewline: true },
      { text: "", start: 2, hasNewline: true },
      { text: "b", start: 3, hasNewline: false },
    ]);
  });

  it("does not open a new line after a trailing newline", () => {
    expect(splitTextLines("a\n", 5)).toEqual([{ text: "a", start: 5, hasNewline: true }]);
    expect(splitTextLines("\n", 0)).toEqual([{ text: "", start: 0, hasNewline: true }]);
  });

  it("keeps an unterminated last line", () => {
    expect(splitTextLines("a\nb", 10)).toEqual([
      { text: "a", start: 10, hasNewline: true },
      { text: "b", start: 12, hasNewline: false },
    ]);
    expect(splitTextLines("b", 0)).toEqual([{ text: "b", start: 0, hasNewline: false }]);
  });

  it("returns no segments for empty text", () => {
    expect(splitTextLines("", 0)).toEqual([]);
  });
});

describe("text decoding", () => {
  it("decodes entities once, folding inline newlines for semantic text", () => {
    expect(decodeText("a &amp;\nb")).toBe("a & b");
    expect(decodeRawText("&lt;b&gt;")).toBe("<b>");
  });
});
