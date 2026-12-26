import { describe, expect, it, vi } from "vitest";

describe("entry isolation", () => {
  it("loads the default scanner through parse only, keeping view, ast and devtools independent", async () => {
    const loadScanner = vi.fn(() => ({ scanSyntax: vi.fn() }));
    vi.resetModules();
    vi.doMock("@/parse/native/scan", loadScanner);
    try {
      const view = await import("@/view");
      expect(typeof view.WikitextView).toBe("function");
      expect(loadScanner).not.toHaveBeenCalled();

      const ast = await import("@/ast");
      expect(typeof ast.flattenNodes).toBe("function");
      expect(typeof ast.getSourceText).toBe("function");
      expect(loadScanner).not.toHaveBeenCalled();

      const devtools = await import("@/devtools");
      expect(typeof devtools.AstTree).toBe("function");
      expect(typeof devtools.snapshotSelection).toBe("function");
      expect(loadScanner).not.toHaveBeenCalled();

      // 正例保证监测路径与默认解析器实际使用的模块一致。
      await import("@/parse");
      expect(loadScanner).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock("@/parse/native/scan");
      vi.resetModules();
    }
  });
});
