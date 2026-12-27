import { describe, expect, it } from "vitest";
import { isBlankAscii, trimAscii, trimEndAscii, trimStartAscii } from "@/shared/whitespace";

describe("ASCII whitespace", () => {
  it("uses the same character set on either edge and preserves all other code units", () => {
    const blank = "\0\t\n\v\f\r ";
    const chars = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code));
    for (const char of [...chars, "\u00a0", "\u2028", "\u3000", "\ufeff", "🌳", "\ud800"]) {
      const kept = blank.includes(char) ? "" : char;
      expect(trimStartAscii(char + "x")).toBe(kept + "x");
      expect(trimEndAscii("x" + char)).toBe("x" + kept);
      expect(isBlankAscii(char)).toBe(kept === "");
    }
    expect(isBlankAscii("")).toBe(true);
    expect(trimAscii(blank)).toBe("");
    expect(trimAscii(blank + "x" + blank)).toBe("x");
  });

  it("leaves long internal runs untouched when trimming the end", () => {
    const content = "a" + " ".repeat(100_000) + "b";
    expect(trimEndAscii(content + " \n")).toBe(content);
  });
});
