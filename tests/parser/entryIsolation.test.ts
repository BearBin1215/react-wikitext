import { describe, expect, it, vi } from "vitest";

describe("entry isolation", () => {
  it("loads the default scanner through parse only, keeping view, ast and devtools independent", async () => {
    const loadScanner = vi.fn(() => ({ scanSyntax: vi.fn() }));
    vi.resetModules();
    vi.doMock("@/parser/scanner/scan", loadScanner);
    try {
      const view = await import("react-wikitext/view");
      expect(typeof view.WikitextView).toBe("function");
      expect(loadScanner).not.toHaveBeenCalled();

      const ast = await import("react-wikitext/ast");
      expect(typeof ast.flattenNodes).toBe("function");
      expect(typeof ast.getSourceText).toBe("function");
      expect(loadScanner).not.toHaveBeenCalled();

      const devtools = await import("react-wikitext/devtools");
      expect(typeof devtools.AstTree).toBe("function");
      expect(typeof devtools.snapshotSelection).toBe("function");
      expect(loadScanner).not.toHaveBeenCalled();

      // 正例保证监测路径与默认解析器实际使用的模块一致。
      await import("react-wikitext/parse");
      expect(loadScanner).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock("@/parser/scanner/scan");
      vi.resetModules();
    }
  });
});
