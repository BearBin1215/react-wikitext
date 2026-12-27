import { describe, expect, it, vi } from "vitest";
import { errorOutput, pad, replaceText, tagOutput, urlEncode } from "@/expand/functions";

describe("bounded parser function output", () => {
  it("matches URI component encoding at each UTF-8 width and rejects malformed input first", () => {
    const text =
      Array.from({ length: 128 }, (_, code) => String.fromCharCode(code)).join("") +
      "\u0080\u07ff\u0800\ud7ff\ue000\uffff\u{10000}\u{10ffff}";
    const encoded = encodeURIComponent(text);
    expect(urlEncode(text, encoded.length)).toBe(encoded);
    expect(urlEncode(text, encoded.length - 1)).toBeUndefined();
    expect(urlEncode("", 0)).toBe("");
    expect(urlEncode("🐼".repeat(30) + "\ud800", 1)).toBeNull();
    expect(urlEncode("\udfff", 0)).toBeNull();
  });

  it.each([
    ["QUERY", "a+b%2F%2B%7E%21%27%F0%9F%90%BC"],
    ["PATH", "a%20b%2F%2B~%21%27%F0%9F%90%BC"],
    ["WIKI", "a_b/%2B~!%27%F0%9F%90%BC"],
  ])("checks the exact encoded length for %s", (mode, expected) => {
    const input = "a b/+~!'🐼";
    expect(urlEncode(input, expected.length, mode)).toBe(expected);
    expect(urlEncode(input, expected.length - 1, mode)).toBeUndefined();
  });

  it("refuses amplified text before invoking the encoder", () => {
    const encode = vi.spyOn(globalThis, "encodeURIComponent");
    try {
      expect(urlEncode("中".repeat(64), 64)).toBeUndefined();
      expect(encode).not.toHaveBeenCalled();
    } finally {
      encode.mockRestore();
    }
  });

  it("counts expression markup, HTML escapes and quoted tag attributes exactly", () => {
    const message = '<&>\u00a0"🌲';
    const error = '<strong class="error">&lt;&amp;&gt;&nbsp;"🌲</strong>';
    expect(errorOutput(message, error.length)).toBe(error);
    expect(errorOutput(message, error.length - 1)).toBeUndefined();
    const attributes = [
      { name: "title", value: '🌲"a"' },
      { name: "data-x", value: "" },
    ];
    const rendered = '<b title="🌲&quot;a&quot;" data-x="">x</b>';
    expect(tagOutput("b", "x", attributes, rendered.length)).toBe(rendered);
    expect(tagOutput("b", "x", attributes, rendered.length - 1)).toBeUndefined();
  });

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
