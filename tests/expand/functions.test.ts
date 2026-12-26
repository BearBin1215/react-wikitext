import { describe, expect, it } from "vitest";
import { pad, replaceText } from "@/expand/functions";

describe("bounded parser function output", () => {
  it("counts padding by code point and checks the UTF-16 length before returning text", () => {
    expect(pad("🐼", 4, "🌲x", "left", 7)).toBe("🌲x🌲🐼");
    expect(pad("🐼", 4, "🌲x", "right", 7)).toBe("🐼🌲x🌲");
    expect(pad("🐼", 4, "🌲x", "left", 6)).toBeUndefined();
    expect(pad("x", 256, "y", "left", 64)).toBeUndefined();
    expect(pad("x", 256, "", "right", 1)).toBe("x");
    expect(pad("🐼", 1, "x", "right", 1)).toBeUndefined();
  });

  it("uses literal non-overlapping replacements and honors finite limits", () => {
    expect(replaceText("aaaa", "a", "b".repeat(32), -1, 64)).toBeUndefined();
    expect(replaceText("aaaa", "a", "b".repeat(32), 2, 64)).toBeUndefined();
    expect(replaceText("aaaa", "a", "b".repeat(32), 2, 66)).toBe("b".repeat(64) + "aa");
    expect(replaceText("aaa", "aa", "$&$1", -2, 5)).toBe("$&$1a");
    expect(replaceText("a b c", "", "🌲", 1, 6)).toBe("a🌲b c");
    expect(replaceText("aaaa", "a", "", 0, 4)).toBe("aaaa");
    expect(replaceText("aaaa", "a", "", -1, 0)).toBe("");
  });
});
