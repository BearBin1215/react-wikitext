import { describe, expect, it, vi } from "vitest";
import { hashText } from "@/ast";
import {
  createTemplateTableProvider,
  createWikitextCompiler,
  type WikitextTemplateProvider,
  type WikitextTemplateRequest,
  type WikitextTemplateSnapshot,
  type WikitextTemplateSource,
} from "@/expand";
import { createWikiparser } from "@/parse";

const parser = createWikiparser();

interface CountingProvider extends WikitextTemplateProvider {
  readonly getCalls: string[];
  readonly batchCalls: string[][];
}

/** 记录请求的 provider；`getMany` 与 `get` 二选一模拟远程源。 */
function countingProvider(
  templates: Record<string, string>,
  options: { readonly many?: boolean } = {},
): CountingProvider {
  const getCalls: string[] = [];
  const batchCalls: string[][] = [];
  const lookup = (title: string): WikitextTemplateSource | null =>
    templates[title] === undefined ? null : { title, source: templates[title]! };
  const snapshot: WikitextTemplateSnapshot = {
    key: "test",
    revision: "v1",
    get(title) {
      getCalls.push(title);
      return lookup(title);
    },
    ...(options.many
      ? {
          async getMany(titles: readonly string[]) {
            batchCalls.push([...titles]);
            return new Map(titles.map((title) => [title, lookup(title)]));
          },
        }
      : {}),
  };
  return {
    key: "test",
    getCalls,
    batchCalls,
    open() {
      return snapshot;
    },
  };
}

function compileInput(text: string, revision = hashText(text)) {
  return { key: "page", revision, text };
}

describe("compiler caching", () => {
  it("reuses template programs across compiles of the same version", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:T": "{{{1}}}" }),
    });
    const input = compileInput("{{T|a}}");
    const first = await compiler.compile(input);
    const second = await compiler.compile(input);
    expect(first.snapshot.source).toBe("a");
    expect(second.snapshot.source).toBe("a");
    expect(compiler.getStats().programCompilations).toBe(1);
    await compiler.dispose();
  });

  it("uses the current page name for every source when the input version is unchanged", async () => {
    const compiler = createWikitextCompiler({ parser, provider: countingProvider({}) });
    const input = compileInput("text");
    await compiler.compile(input, { pageName: "First" });
    const next = await compiler.compile(input, { pageName: "Second" });
    expect(next.snapshot.graph.sources.map((source) => source.title)).toEqual([
      "Second",
      "Second",
      "Second",
    ]);
    await compiler.dispose();
  });

  it("applies tighter parse limits to previously compiled templates", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:T": "01234567890" }),
    });
    const input = compileInput("{{T}}");
    await compiler.compile(input);
    await expect(
      compiler.compile(input, {
        parseOptions: { maxSourceLength: 10 },
        failureMode: "throw",
      }),
    ).rejects.toMatchObject({ code: "TEMPLATE_PARSE_FAILED" });
    await compiler.dispose();
  });

  it("keeps instance caches isolated", async () => {
    const provider = countingProvider({ "Template:T": "a" });
    const one = createWikitextCompiler({ parser, provider });
    const two = createWikitextCompiler({ parser, provider });
    await one.compile(compileInput("{{T}}"));
    await two.compile(compileInput("{{T}}"));
    // 两个实例各自编译一次；不共享模板语法程序。
    expect(one.getStats().programCompilations).toBe(1);
    expect(two.getStats().programCompilations).toBe(1);
    await one.dispose();
    await two.dispose();
  });

  it("retains completed fetches on invalidate and clears them on clearCache", async () => {
    const provider = countingProvider({ "Template:T": "ok" });
    const compiler = createWikitextCompiler({ parser, provider });
    const input = compileInput("{{T}}");
    await compiler.compile(input);
    compiler.invalidate();
    await compiler.compile(input);
    expect(compiler.getStats().fetch).toMatchObject({ hits: 1, misses: 1, entries: 1 });
    expect(provider.getCalls).toHaveLength(1);
    compiler.clearCache();
    expect(compiler.getStats().fetch).toMatchObject({ hits: 0, misses: 0, entries: 0 });
    await compiler.compile(input);
    expect(provider.getCalls).toHaveLength(2);
    await compiler.dispose();
  });

  it("rejects compiles after dispose", async () => {
    const compiler = createWikitextCompiler({ parser, provider: countingProvider({}) });
    await compiler.dispose();
    await expect(compiler.compile(compileInput("x"))).rejects.toMatchObject({ code: "DISPOSED" });
  });
});

describe("compiler scheduling", () => {
  it("retries a missing batch result instead of caching it as a missing template", async () => {
    const get = vi.fn(() => null);
    const getMany = vi
      .fn()
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map([["Template:T", { source: "ok" }]]));
    const compiler = createWikitextCompiler({
      parser,
      provider: {
        key: "test",
        open: () => ({ key: "test", revision: "v1", get, getMany }),
      },
    });
    const input = compileInput("{{T}}");
    const first = await compiler.compile(input);
    expect(first.snapshot.source).toBe("{{T}}");
    expect(first.snapshot.diagnostics).toContainEqual(
      expect.objectContaining({ code: "TEMPLATE_RESOLVE_FAILED" }),
    );
    const second = await compiler.compile(input);
    expect(second.snapshot.source).toBe("ok");
    expect(second.status).toBe("complete");
    expect(getMany).toHaveBeenCalledTimes(2);
    expect(get).not.toHaveBeenCalled();
    await compiler.dispose();
  });

  it("batches statically known independent titles", async () => {
    const provider = countingProvider({ "Template:A": "a", "Template:B": "b" }, { many: true });
    const compiler = createWikitextCompiler({ parser, provider, fetch: { batchSize: 10 } });
    const result = await compiler.compile(compileInput("{{A}}{{B}}"));
    expect(result.snapshot.source).toBe("ab");
    expect(provider.batchCalls).toEqual([["Template:A", "Template:B"]]);
    expect(result.stats.batches).toBe(1);
    await compiler.dispose();
  });

  it("does not fetch templates from untaken branches", async () => {
    const provider = countingProvider({ "Template:A": "a", "Template:B": "b" });
    const compiler = createWikitextCompiler({ parser, provider });
    const result = await compiler.compile(compileInput("{{#if:1|{{A}}|{{B}}}}"));
    expect(result.snapshot.source).toBe("a");
    expect(provider.getCalls).toEqual(["Template:A"]);
    await compiler.dispose();
  });

  it.each([
    { many: false, concurrency: 1 },
    { many: false, concurrency: 4 },
    { many: true, concurrency: 1 },
    { many: true, concurrency: 4 },
  ])(
    "produces stable output with getMany=$many and concurrency=$concurrency",
    async ({ many, concurrency }) => {
      const templates = { "Template:A": "[{{B}}]", "Template:B": "b", "Template:C": "c" };
      const sources = ["{{A}}{{C}}", "{{C}}{{A}}"];
      const compiler = createWikitextCompiler({
        parser,
        provider: countingProvider(templates, { many }),
        fetch: { concurrency, batchSize: 1 },
      });
      const results: string[] = [];
      for (const source of sources) {
        // 后一次编译需要复用前一次写入的缓存。
        // oxlint-disable-next-line eslint/no-await-in-loop
        results.push((await compiler.compile(compileInput(source))).snapshot.source);
      }
      expect(results).toEqual(["[b]c", "c[b]"]);
      await compiler.dispose();
    },
  );

  it("keeps working when cache entries are evicted immediately", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: createTemplateTableProvider({
        key: "table",
        revision: "v1",
        templates: { "Template:T": "{{{1}}}" },
      }),
      cache: { maxEntries: 1, maxBytes: 64 },
    });
    for (const value of ["a", "b", "c"]) {
      // 逐次编译触发同一缓存的淘汰，不能并行执行。
      // oxlint-disable-next-line eslint/no-await-in-loop
      const result = await compiler.compile(compileInput(`{{T|${value}}}`));
      expect(result.snapshot.source).toBe(value);
    }
    await compiler.dispose();
  });
});

describe("compiler source graph", () => {
  it("keeps nested invocation records with scopes and outputs", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:T": "[{{{1}}}]", "Template:U": "u" }),
    });
    const result = await compiler.compile(compileInput("{{T|{{U}}}}"));
    expect(result.snapshot.source).toBe("[u]");
    const invocations = result.snapshot.graph.invocations;
    const outer = invocations.find((invocation) => invocation.name === "Template:T");
    const inner = invocations.find((invocation) => invocation.name === "Template:U");
    expect(outer?.status).toBe("expanded");
    expect(outer?.outputs).toHaveLength(1);
    const reference = invocations.find((invocation) => invocation.kind === "argument");
    // 因果链：页面 -> 模板 T -> 参数引用 -> 参数里的模板 U。
    expect(inner?.parentId).toBe(reference?.id);
    expect(reference?.parentId).toBe(outer?.id);
    // 参数值在调用方作用域求值，因此它捕获的是页面根作用域。
    expect(inner?.scopeId).toBe("scope:root");
    // 页面调用位置与模板体失败位置分别记录，不再压成一个顶层范围。
    const calls = result.snapshot.graph.invocations.map((invocation) => invocation.kind);
    expect(calls).toContain("argument");
    await compiler.dispose();
  });

  it("records fallback without rewriting attempted output spans", async () => {
    const compiler = createWikitextCompiler({
      parser: {
        ...parser,
        compile(source, options) {
          if (source === "ab") {
            throw new Error("rejected final source");
          }
          return parser.compile(source, options);
        },
      },
      provider: countingProvider({ "Template:A": "a", "Template:B": "b" }),
    });
    const result = await compiler.compile(compileInput("{{A}}{{B}}"));
    expect(result.status).toBe("fallback");
    expect(result.snapshot.source).toBe("{{A}}{{B}}");
    expect(result.attemptedSourceId).toMatch(/^expanded:/u);
    const fallback = result.snapshot.diagnostics.at(-1);
    expect(fallback).toMatchObject({ code: "FINAL_PARSE_FALLBACK" });
    expect(fallback?.location?.sourceId).toBe(result.attemptedSourceId);
    await compiler.dispose();
  });

  it("fails the whole compile when the expanded text exceeds the hard limit", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:Long": "0123456789" }),
    });
    await expect(
      compiler.compile(compileInput("{{Long}}"), { budget: { maxExpandedLength: 5 } }),
    ).rejects.toMatchObject({ code: "EXPANSION_TOO_LARGE" });
    await compiler.dispose();
  });
});

describe("provider contract", () => {
  it("releases the opened session even when compilation fails", async () => {
    const release = vi.fn();
    const compiler = createWikitextCompiler({
      parser,
      provider: {
        key: "test",
        open() {
          return {
            key: "test",
            revision: "v1",
            get: () => {
              throw new Error("boom");
            },
            release,
          };
        },
      },
    });
    const result = await compiler.compile(compileInput("{{T}}"));
    expect(result.status).toBe("partial");
    expect(release).toHaveBeenCalledTimes(1);
    await compiler.dispose();
  });

  it("rejects a provider that returns a malformed snapshot", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: {
        key: "test",
        open: () => ({ key: "test" }) as unknown as WikitextTemplateSnapshot,
      },
    });
    await expect(compiler.compile(compileInput("x"))).rejects.toMatchObject({
      code: "INVALID_PROVIDER",
    });
    await compiler.dispose();
  });
});

describe("request context", () => {
  it("passes page context and the real call location", async () => {
    const requests: WikitextTemplateRequest[] = [];
    const compiler = createWikitextCompiler({
      parser,
      provider: {
        key: "test",
        open() {
          return {
            key: "test",
            revision: "v1",
            get(_title, request) {
              requests.push(request);
              return { title: request.title, source: "x" };
            },
          };
        },
      },
    });
    await compiler.compile(compileInput("{{T}}"), { pageName: "Demo" });
    expect(requests[0]).toMatchObject({
      title: "Template:T",
      pageName: "Demo",
      location: { start: 0, end: 5 },
    });
    expect(requests[0]?.callerTitle).toBeUndefined();
    await compiler.dispose();
  });
});
