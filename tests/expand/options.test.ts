import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  createTemplateTableProvider,
  createWikitextCompiler,
  type WikitextTemplateRequest,
  type WikitextTemplateSnapshot,
} from "react-wikitext/expand";
import { createWikiparser } from "react-wikitext/parse";
import { compileWikitext, templateProvider } from "../helpers/expand";

const request: WikitextTemplateRequest = {
  title: "Template:Own",
  location: { sourceId: "input:test@1", start: 0, end: 0 },
};

function snapshotOf(table: unknown): WikitextTemplateSnapshot {
  const provider = createTemplateTableProvider({
    key: "test",
    revision: "v1",
    templates: table as never,
  });
  return provider.open({ key: "page", revision: "1" }) as WikitextTemplateSnapshot;
}

describe("template table provider", () => {
  it("looks up records and maps by the exact requested title", async () => {
    const fromRecord = await compileWikitext("{{Box}}/{{Missing}}", {
      templates: { "Template:Box": "box" },
    });
    expect(fromRecord.snapshot.source).toBe("box/{{Missing}}");
    expect(fromRecord.status).toBe("partial");
    expect(fromRecord.snapshot.diagnostics[0]).toMatchObject({
      code: "TEMPLATE_NOT_FOUND",
      templateTitle: "Template:Missing",
    });
    const fromMap = await compileWikitext("{{Box}}", {
      templates: new Map([["Template:Box", "map"]]),
    });
    expect(fromMap.snapshot.source).toBe("map");
    expect(fromMap.status).toBe("complete");
  });

  it("does not fall back to short or differently cased keys", async () => {
    const result = await compileWikitext("{{Box}}", {
      templates: { Box: "short", "template:box": "lower" },
    });
    expect(result.snapshot.source).toBe("{{Box}}");
    expect(result.snapshot.diagnostics[0]).toMatchObject({
      code: "TEMPLATE_NOT_FOUND",
      templateTitle: "Template:Box",
    });
  });

  it("copies only own enumerable entries", () => {
    const table = Object.create({ "Template:Inherited": "inherited" }) as Record<string, string>;
    table["Template:Own"] = "own";
    Object.defineProperty(table, "Template:Hidden", { value: "hidden", enumerable: false });
    const snapshot = snapshotOf(table);
    expect(snapshot.get("Template:Own", request)).toMatchObject({ source: "own" });
    expect(snapshot.get("Template:Inherited", request)).toBeNull();
    expect(snapshot.get("Template:Hidden", request)).toBeNull();
  });

  it("keeps prototype-ish keys as plain data", () => {
    const snapshot = snapshotOf({ ["__proto__"]: "proto", toString: "stringified" });
    expect(snapshot.get("__proto__", request)).toMatchObject({ source: "proto" });
    expect(snapshot.get("toString", request)).toMatchObject({ source: "stringified" });
    expect(snapshot.get("constructor", request)).toBeNull();
  });

  it("accepts objects without a prototype", () => {
    const table = Object.assign(Object.create(null) as Record<string, string>, {
      "Template:Box": "bare",
    });
    expect(snapshotOf(table).get("Template:Box", request)).toMatchObject({ source: "bare" });
  });

  it("preserves empty templates and missing entries in maps", () => {
    const snapshot = snapshotOf(
      new Map([
        ["Template:A", "a"],
        ["Template:B", ""],
      ]),
    );
    expect(snapshot.get("Template:A", request)).toMatchObject({ source: "a" });
    expect(snapshot.get("Template:B", request)).toMatchObject({ source: "" });
    expect(snapshot.get("Template:C", request)).toBeNull();
  });

  it("accepts records and maps from another realm", () => {
    const record = runInNewContext('({ "Template:Box": "record" })') as Record<string, string>;
    const map = runInNewContext('new Map([["Template:Box", "map"]])') as Map<string, string>;
    expect(snapshotOf(record).get("Template:Box", request)).toMatchObject({ source: "record" });
    expect(snapshotOf(map).get("Template:Box", request)).toMatchObject({ source: "map" });
  });

  it("accepts getMany results from another realm", async () => {
    const map = runInNewContext(
      'new Map([["Template:Box", { title: "Template:Box", source: "ok" }]])',
    ) as ReadonlyMap<string, { title: string; source: string }>;
    const result = await compileWikitext("{{Box}}", {
      provider: {
        key: "test",
        open: () => ({ key: "test", revision: "1", get: () => null, getMany: () => map }),
      },
    });
    expect(result.snapshot.source).toBe("ok");
  });

  it("rejects invalid tables at provider construction", () => {
    const invalid: readonly unknown[] = [
      undefined,
      null,
      "templates",
      [],
      { "Template:A": 1 },
      new Map([[1, "x"]]),
      new Map([["Template:A", 1]]),
      new Set([["Template:A", "a"]]),
      new WeakMap(),
      new String("Template:A"),
      {
        get: () => undefined,
        has: () => false,
        [Symbol.iterator]: () => ["Template:A"][Symbol.iterator](),
      },
    ];
    for (const table of invalid) {
      expect(() =>
        createTemplateTableProvider({ key: "test", revision: "v1", templates: table as never }),
      ).toThrowError(
        expect.objectContaining({ name: "WikitextExpandError", code: "INVALID_PROVIDER" }),
      );
    }
  });

  it("copies the table when the provider is constructed", async () => {
    const templates = { "Template:A": "first" };
    const provider = createTemplateTableProvider({ key: "test", revision: "v1", templates });
    templates["Template:A"] = "second";
    const compiler = createWikitextCompiler({ parser: createWikiparser(), provider });
    try {
      const first = await compiler.compile({ key: "page", revision: "1", text: "{{A}}" });
      expect(first.snapshot.source).toBe("first");
      templates["Template:A"] = "third";
      const next = await compiler.compile({ key: "page", revision: "2", text: "[{{A}}]" });
      expect(next.snapshot.source).toBe("[first]");
    } finally {
      await compiler.dispose();
    }
    const updated = createTemplateTableProvider({ key: "test", revision: "v2", templates });
    const result = await compileWikitext("{{A}}", { provider: updated });
    expect(result.snapshot.source).toBe("third");
  });
});

describe("provider validation and caching", () => {
  it("rejects invalid providers with an otherwise valid parser", () => {
    const base = createWikiparser();
    const compile = vi.fn(base.compile);
    const parser = { ...base, compile };
    for (const provider of [undefined, null, {}, { key: "test", open: 1 }]) {
      expect(() => createWikitextCompiler({ parser, provider: provider as never })).toThrowError(
        expect.objectContaining({ name: "WikitextExpandError", code: "INVALID_EXPAND_OPTIONS" }),
      );
    }
    expect(compile).not.toHaveBeenCalled();
  });

  it("caches nested template lookups, missing results and failures by title", async () => {
    const templates: Record<string, string> = {
      "Template:Outer": "[{{Middle}}]",
      "Template:Middle": "{{Inner}}",
      "Template:Inner": "inner",
    };
    const get = vi.fn((title: string) => ({ title, source: templates[title]! }));
    const result = await compileWikitext("{{Outer}}{{Outer}}", { provider: templateProvider(get) });
    expect(result.snapshot.source).toBe("[inner][inner]");
    expect(result.status).toBe("complete");
    expect(get.mock.calls.map(([title]) => title)).toEqual([
      "Template:Outer",
      "Template:Middle",
      "Template:Inner",
    ]);

    const missing = vi.fn(() => null);
    const cachedMissing = await compileWikitext("{{Nope}}{{Nope}}", {
      provider: templateProvider(missing),
    });
    expect(missing).toHaveBeenCalledTimes(1);
    expect(cachedMissing.snapshot.diagnostics.map((entry) => entry.code)).toEqual([
      "TEMPLATE_NOT_FOUND",
      "TEMPLATE_NOT_FOUND",
    ]);

    const failing = vi.fn(() => {
      throw new Error("boom");
    });
    const cachedFailure = await compileWikitext("{{Nope}}{{Nope}}", {
      provider: templateProvider(failing),
    });
    expect(failing).toHaveBeenCalledTimes(1);
    expect(cachedFailure.snapshot.diagnostics.map((entry) => entry.code)).toEqual([
      "TEMPLATE_RESOLVE_FAILED",
      "TEMPLATE_RESOLVE_FAILED",
    ]);
  });
});
