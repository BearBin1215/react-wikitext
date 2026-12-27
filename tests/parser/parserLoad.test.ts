import { describe, expect, it, vi } from "vitest";

describe("parser isolation", () => {
  it("loads and parses without reading or replacing a global parser", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "Parser");
    const read = vi.fn(() => {
      throw new Error("Unexpected global parser access");
    });
    Object.defineProperty(globalThis, "Parser", { configurable: true, get: read });
    try {
      vi.resetModules();
      const { createWikiparser } = await import("react-wikitext/parse");
      expect(createWikiparser().parse("[[A]]").meta.parser).toBe("react-wikitext");
      expect(read).not.toHaveBeenCalled();
      expect(Object.getOwnPropertyDescriptor(globalThis, "Parser")?.get).toBe(read);
    } finally {
      if (original) Object.defineProperty(globalThis, "Parser", original);
      else Reflect.deleteProperty(globalThis, "Parser");
    }
  });
});
