import { describe, expect, it, vi } from "vitest";
import { hashText, restoreWikitextSnapshot, serializeWikitextSnapshot } from "react-wikitext/ast";
import {
  createTemplateTableProvider,
  createWikitextCompiler,
  type WikitextTemplateProvider,
  type WikitextTemplateRequest,
  type WikitextTemplateSnapshot,
  type WikitextTemplateSource,
} from "react-wikitext/expand";
import { createWikiparser } from "react-wikitext/parse";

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

describe("effective parse limits", () => {
  it.each([
    ["{{#urlencode:中 🌳}}", encodeURIComponent("中 🌳"), "complete"],
    ['{{#tag:span|x|title="""}}', '<span title="&quot;&quot;&quot;">x</span>', "complete"],
    ["{{#expr:&<&}}", '<strong class="error">Expression error: &amp;&lt;&amp;</strong>', "partial"],
  ])("matches cold and cached budgets for %s", async (template, output, status) => {
    const create = () =>
      createWikitextCompiler({ parser, provider: countingProvider({ "Template:T": template }) });
    const warm = create();
    const input = compileInput("{{T}}");
    const run = (compiler: ReturnType<typeof create>, maxExpandedLength: number) =>
      compiler.compile(input, { retainSyntax: true, budget: { maxExpandedLength } });
    const exact = await run(warm, 2 * output.length);
    expect(exact.status).toBe(status);
    expect(exact.snapshot.source).toBe(output);
    expect(restoreWikitextSnapshot(serializeWikitextSnapshot(exact.snapshot))).toEqual(
      exact.snapshot,
    );
    const cold = create();
    const [first, cached] = await Promise.all([
      run(cold, output.length - 1),
      run(warm, output.length - 1),
    ]);
    expect(first.stats.programCompilations).toBe(1);
    expect(cached.stats.programCacheHits).toBe(1);
    expect(cached.status).toBe("partial");
    expect(cached.snapshot.source).toBe(input.text);
    expect(cached.snapshot.diagnostics.at(-1)).toMatchObject({
      code: "LENGTH_BUDGET_EXCEEDED",
      invocationId: "call-2",
    });
    expect(restoreWikitextSnapshot(serializeWikitextSnapshot(cached.snapshot))).toEqual(
      first.snapshot,
    );
    await expect(
      warm.compile(input, {
        failureMode: "throw",
        budget: { maxExpandedLength: output.length - 1 },
      }),
    ).rejects.toMatchObject({
      code: "EXPANSION_BUDGET_EXCEEDED",
      location: { start: 0, end: template.length },
    });
    const fresh = create();
    await Promise.all(
      [warm, fresh].map(async (compiler) => {
        await expect(run(compiler, input.text.length - 1)).rejects.toMatchObject({
          code: "EXPANSION_TOO_LARGE",
        });
      }),
    );
    expect((await run(warm, 2 * output.length)).snapshot).toEqual(exact.snapshot);
    await Promise.all([warm.dispose(), cold.dispose(), fresh.dispose()]);
  });

  it("checks body markup at final parse and rebuilds the original under the same limits", async () => {
    const templates = { "Template:T": "[[x]]".repeat(12) };
    const create = () => createWikitextCompiler({ parser, provider: countingProvider(templates) });
    const input = compileInput("{{T}}");
    const warm = create();
    const cold = create();
    const original = await warm.compile(input);
    const options = { parseOptions: { maxSyntaxNodes: 10 }, retainSyntax: true };
    const [first, cached] = await Promise.all([
      cold.compile(input, options),
      warm.compile(input, options),
    ]);
    expect(cached.status).toBe("fallback");
    expect(cached.snapshot.source).toBe(input.text);
    expect(cached.snapshot.syntax).toEqual(parser.compile(input.text, options.parseOptions).syntax);
    expect(cached.outputSourceId).toBe(cached.snapshot.activeSourceId);
    expect(cached.snapshot.graph.sources.find((s) => s.id === cached.attemptedSourceId)?.text).toBe(
      templates["Template:T"],
    );
    expect(cached.stats).toMatchObject({ providerRequests: 0, programCacheHits: 0 });
    expect(cached.snapshot.diagnostics).toMatchObject([
      { code: "FINAL_PARSE_FALLBACK", location: { sourceId: cached.attemptedSourceId } },
    ]);
    await expect(warm.compile(input, { ...options, failureMode: "throw" })).rejects.toMatchObject({
      code: "FINAL_PARSE_FAILED",
      cause: { code: "SOURCE_TOO_COMPLEX" },
    });
    expect(restoreWikitextSnapshot(serializeWikitextSnapshot(cached.snapshot))).toEqual(
      first.snapshot,
    );
    const again = await warm.compile(input);
    expect(again.stats.programCacheHits).toBe(1);
    expect(again.snapshot).toEqual(original.snapshot);
    await Promise.all([warm.dispose(), cold.dispose()]);
  });

  it("rejects excessive call structure locally even when the template program was cached", async () => {
    const provider = countingProvider({ "Template:T": "{{!}}".repeat(12) });
    const compiler = createWikitextCompiler({ parser, provider });
    const input = compileInput("{{T}}");
    const original = await compiler.compile(input);
    const limited = await compiler.compile(input, { parseOptions: { maxSyntaxNodes: 10 } });
    expect(limited.status).toBe("partial");
    expect(limited.snapshot.diagnostics).toMatchObject([{ code: "TEMPLATE_PARSE_FAILED" }]);
    expect(limited.stats).toMatchObject({ providerRequests: 0, programCacheHits: 0 });
    expect((await compiler.compile(input)).snapshot).toEqual(original.snapshot);
    await compiler.dispose();
  });

  it("uses raised parser defaults for the final parse, including page cache hits", async () => {
    const compiler = createWikitextCompiler({
      parser: createWikiparser({
        defaults: { maxSyntaxNodes: 1, maxSemanticNodes: 1, maxDepth: 1 },
      }),
      provider: countingProvider({}),
    });
    const input = compileInput("x");
    const parseOptions = { maxSyntaxNodes: 10, maxSemanticNodes: 3, maxDepth: 2 };
    const compile = () => compiler.compile(input, { parseOptions, failureMode: "throw" });
    expect((await compile()).status).toBe("complete");
    expect((await compile()).snapshot.meta.limits).toMatchObject(parseOptions);
    await expect(compiler.compile(input)).rejects.toMatchObject({ code: "SOURCE_TOO_COMPLEX" });
    await compiler.dispose();
  });

  it("checks the filtered template length before handing it to the parser", async () => {
    const compile = vi.fn(parser.compile);
    const compiler = createWikitextCompiler({
      parser: { ...parser, compile },
      provider: countingProvider({
        "Template:T": "ab<noinclude>ignored</noinclude>cde\r\n",
        "Template:U": "ab<noinclude>ignored</noinclude>cdef\r\n",
      }),
    });
    const options = { parseOptions: { maxSourceLength: 5 }, failureMode: "throw" } as const;
    expect((await compiler.compile(compileInput("{{T}}"), options)).snapshot.source).toBe("abcde");
    await expect(compiler.compile(compileInput("{{U}}"), options)).rejects.toMatchObject({
      code: "TEMPLATE_PARSE_FAILED",
      cause: { code: "SOURCE_TOO_LONG" },
    });
    expect(compile.mock.calls.some(([text]) => text === "abcdef")).toBe(false);
    await compiler.dispose();
  });

  it.each([{ maxSemanticNodes: 1 }, { maxDepth: 1 }])(
    "rejects a fallback that would violate %j even with cached syntax",
    async (parseOptions) => {
      const compiler = createWikitextCompiler({ parser, provider: countingProvider({}) });
      const input = compileInput("x");
      await compiler.compile(input);
      await expect(
        compiler.compile(input, { parseOptions, failureMode: "throw" }),
      ).rejects.toMatchObject({
        code: "FINAL_PARSE_FAILED",
        cause: { code: "SOURCE_TOO_COMPLEX" },
      });
      await expect(compiler.compile(input, { parseOptions })).rejects.toMatchObject({
        code: "SOURCE_TOO_COMPLEX",
      });
      await compiler.dispose();
    },
  );

  it("applies syntax limits to the combined output and semantic limits to a valid fallback", async () => {
    const compiler = createWikitextCompiler({
      parser: createWikiparser({ defaults: { maxSemanticNodes: 1 } }),
      provider: countingProvider({ "Template:T": "[[X]] " }),
    });
    const input = compileInput("{{T}}{{T}}{{T}}");
    const parseOptions = { maxSyntaxNodes: 10, maxSemanticNodes: 5 };
    const fallback = await compiler.compile(input, { parseOptions });
    expect(fallback.status).toBe("fallback");
    expect(fallback.snapshot.meta.limits).toMatchObject(parseOptions);
    expect(fallback.snapshot.diagnostics.at(-1)?.message).toMatch(/syntax/iu);
    await expect(
      compiler.compile(input, { parseOptions, failureMode: "throw" }),
    ).rejects.toMatchObject({
      code: "FINAL_PARSE_FAILED",
      cause: { code: "SOURCE_TOO_COMPLEX" },
    });
    expect(compiler.getStats().programCacheHits).toBeGreaterThan(0);
    await compiler.dispose();
  });

  it("checks dynamic names before adding parser delimiters and waits for dependencies", async () => {
    const provider = countingProvider({
      "Template:N": "ngTemplateName",
      "Template:LongTemplateName": "OK",
    });
    const compiler = createWikitextCompiler({ parser, provider });
    const options = { parseOptions: { maxSourceLength: 16 }, failureMode: "throw" } as const;
    const result = await compiler.compile(compileInput("{{ Lo{{N}} }}"), options);
    expect(result.status).toBe("complete");
    expect(result.snapshot.source).toBe("OK");
    expect(result.snapshot.diagnostics).toEqual([]);
    expect(provider.getCalls).toEqual(["Template:N", "Template:LongTemplateName"]);
    await expect(compiler.compile(compileInput("{{ XLo{{N}} }}"), options)).rejects.toMatchObject({
      code: "TEMPLATE_NOT_FOUND",
      message: expect.stringContaining("XLongTemplateName"),
    });
    expect(provider.getCalls).toHaveLength(2);
    await compiler.dispose();
  });

  it.each([true, false])(
    "isolates dynamic title cache entries across budgets (strict first: %s)",
    async (strictFirst) => {
      const compile = vi.fn(parser.compile);
      const compiler = createWikitextCompiler({
        parser: { ...parser, compile },
        provider: countingProvider({ "Template:Name": "Target", "Template:Target": "OK" }),
      });
      const input = compileInput("{{ {{Name}} }}");
      const run = (strict: boolean) =>
        compiler.compile(input, {
          parseOptions: strict
            ? { maxSourceLength: 16, maxDepth: 8, maxSyntaxNodes: 12 }
            : { maxSourceLength: 30, maxDepth: 16, maxSyntaxNodes: 24 },
          failureMode: "throw",
        });
      for (const strict of [strictFirst, !strictFirst, strictFirst]) {
        // 按相反顺序命中同一实例的正反两组缓存。
        // oxlint-disable-next-line eslint/no-await-in-loop
        const result = await run(strict);
        expect(result.snapshot.source).toBe("OK");
        expect(result.snapshot.diagnostics).toEqual([]);
      }
      const titles = compile.mock.calls.filter(([source]) => source === "{{Target}}");
      expect(titles).toHaveLength(2);
      expect(titles.map(([, options]) => options)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ maxSourceLength: 16, maxDepth: 8, maxSyntaxNodes: 12 }),
          expect.objectContaining({ maxSourceLength: 30, maxDepth: 16, maxSyntaxNodes: 24 }),
        ]),
      );
      await compiler.dispose();
    },
  );

  it("allows empty output with a zero expansion length limit", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:T": "" }),
    });
    const result = await compiler.compile(compileInput("{{T}}"), {
      parseOptions: { maxSourceLength: 10 },
      budget: { maxExpandedLength: 0 },
      failureMode: "throw",
    });
    expect(result.snapshot.source).toBe("");
    expect(result.snapshot.meta.limits.maxSourceLength).toBe(10);
    await compiler.dispose();
  });
});

describe("compiler caching", () => {
  it.each([
    [
      ["test", "1", "2.3"],
      ["test", "1.2", "3"],
    ],
    [
      ["test\0scope", "v1", "r"],
      ["test", "scope\0v1", "r"],
    ],
  ] as const)(
    "keeps snapshot and template version fields distinct for %j and %j",
    async (before, after) => {
      let updated = false;
      const compiler = createWikitextCompiler({
        parser,
        provider: {
          key: "test",
          open() {
            const [key, revision, version] = updated ? after : before;
            const source = updated ? "new" : "old";
            return { key, revision, get: (title) => ({ title, source, revision: version }) };
          },
        },
      });
      const input = compileInput("{{T}}");
      const first = await compiler.compile(input);
      updated = true;
      const next = await compiler.compile(input);
      expect(first.snapshot.source).toBe("old");
      expect(next.snapshot.source).toBe("new");
      expect(next.dependencies).toMatchObject([{ revision: after[2], cached: false }]);
      const sourceId = (graph: typeof next.snapshot.graph) =>
        graph.sources.find((source) => source.role === "template")!.id;
      expect(sourceId(next.snapshot.graph)).not.toBe(sourceId(first.snapshot.graph));
      await compiler.dispose();
    },
  );

  it("preserves dependency and graph order when only a later title is cached", async () => {
    const provider = countingProvider({ "Template:A": "a", "Template:B": "b" });
    const compiler = createWikitextCompiler({ parser, provider });
    await compiler.compile(compileInput("{{B}}"));
    const result = await compiler.compile(compileInput("{{A}}{{B}}"));
    expect(result.dependencies).toMatchObject([
      { title: "Template:A", cached: false },
      { title: "Template:B", cached: true },
    ]);
    const templates = result.snapshot.graph.sources.filter(({ role }) => role === "template");
    expect(templates.map(({ title }) => title)).toEqual(["Template:A", "Template:B"]);
    expect(result.dependencies.map(({ revision }) => revision)).toEqual(
      templates.map(({ revision }) => revision),
    );
    expect(result.stats).toMatchObject({ providerRequests: 1, programCompilations: 1 });
    expect(compiler.getStats()).toMatchObject({ providerRequests: 2, programCompilations: 2 });
    await compiler.dispose();
  });

  it("includes long negative lookup keys in the cache byte limit", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({}),
      cache: { maxBytes: 64 },
    });
    await compiler.compile(compileInput("{{" + "X".repeat(128) + "}}"));
    expect(compiler.getStats().fetch.entries).toBe(0);
    await compiler.dispose();
  });

  it("charges each use of a trimmed argument even after a template cache hit", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:T": "{{{x}}}{{{x}}}" }),
    });
    const input = compileInput("{{T|x=  {{padright:a|16|b}}  }}");
    const exact = await compiler.compile(input, { budget: { maxExpandedLength: 80 } });
    expect(exact.snapshot.source).toBe(("a" + "b".repeat(15)).repeat(2));
    expect(
      exact.snapshot.graph.invocations.find((call) => call.name === "padright")?.outputs,
    ).toMatchObject([
      { start: 0, end: 16 },
      { start: 16, end: 32 },
    ]);
    const over = await compiler.compile(input, { budget: { maxExpandedLength: 47 } });
    expect(over.stats.programCacheHits).toBe(1);
    expect(over.snapshot.source).toBe(input.text);
    expect(over.snapshot.graph.invocations).toMatchObject([
      { kind: "template", status: "preserved" },
      { kind: "argument", status: "expanded" },
      { kind: "parserFunction", status: "expanded" },
      { kind: "argument", status: "preserved", reason: "LENGTH_BUDGET_EXCEEDED" },
    ]);
    await compiler.dispose();
  });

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

  it("reuses a template program across calling pages without sharing page sources", async () => {
    const provider = countingProvider({ "Template:T": "{{{1}}}" });
    const compiler = createWikitextCompiler({ parser, provider });
    await compiler.compile({ key: "A", revision: "1", text: "{{T|a}}" });
    const result = await compiler.compile({ key: "B", revision: "1", text: "{{T|b}}" });
    expect(result.snapshot.source).toBe("b");
    expect(result.snapshot.meta.pageName).toBe("B");
    expect(result.stats).toMatchObject({ programCacheHits: 1, providerRequests: 0 });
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
  it("counts missing and cached titles in the cumulative template budget", async () => {
    const provider = countingProvider({ "Template:T": "{{A}}", "Template:A": "ok" });
    const compiler = createWikitextCompiler({ parser, provider });
    await compiler.compile(compileInput("{{Missing}}"));
    await expect(
      compiler.compile(compileInput("{{Missing}}{{T}}"), {
        budget: { maxTemplates: 2 },
      }),
    ).rejects.toMatchObject({ code: "EXPANSION_BUDGET_EXCEEDED" });
    expect(provider.getCalls).toEqual(["Template:Missing", "Template:T"]);
    await compiler.dispose();
  });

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

  it("uses the configured depth for deeply nested calls without relying on the JS stack", async () => {
    const depth = 1200;
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:End": "x" }),
    });
    const input = compileInput("{{uc:".repeat(depth) + "{{End}}" + "}}".repeat(depth));
    const result = await compiler.compile(input, {
      budget: { maxDepth: depth + 1, maxInvocations: depth + 1 },
      parseOptions: { maxDepth: depth * 4 },
    });
    expect(result.snapshot.source).toBe("X");
    expect(result.stats.invocationCount).toBe(depth + 1);
    await compiler.dispose();
  });

  it("short-circuits a long switch within the template budget", async () => {
    const keys = Array.from({ length: 260 }, (_, i) => "K" + i);
    const provider = countingProvider(
      Object.fromEntries(keys.map((key) => ["Template:" + key, key])),
    );
    const compiler = createWikitextCompiler({ parser, provider });
    const input = compileInput(
      "{{#switch:K259|" +
        keys.map((key) => "{{" + key + "}}").join("|") +
        "|{{Unused}}|x=yes|#default=no}}" +
        "{{uc:y}}".repeat(100),
    );
    const result = await compiler.compile(input, {
      budget: { maxTemplates: keys.length },
      failureMode: "throw",
    });
    expect(result.snapshot.source).toBe("yes" + "Y".repeat(100));
    expect(provider.getCalls).toEqual(keys.map((key) => "Template:" + key));
    await compiler.dispose();
  });

  it("batches independent keys before reading the selected value", async () => {
    const keys = Array.from({ length: 260 }, (_, i) => "K" + i);
    const provider = countingProvider(
      {
        "Template:T": "{{{k|{{Unused}}}}}/{{{k}}}",
        ...Object.fromEntries(keys.map((key) => ["Template:" + key, "k"])),
        "Template:Value": "ok",
      },
      { many: true },
    );
    const compiler = createWikitextCompiler({ parser, provider, fetch: { batchSize: 300 } });
    const fields = keys.map((key) => "{{" + key + "}}={{Unused}}");
    fields[fields.length - 1] = "{{K259}}={{Value}}";
    const result = await compiler.compile(compileInput("{{T|" + fields.join("|") + "}}"), {
      failureMode: "throw",
    });
    expect(result.snapshot.source).toBe("ok/ok");
    expect(provider.batchCalls).toEqual([
      ["Template:T"],
      keys.map((key) => "Template:" + key),
      ["Template:Value"],
    ]);
    expect(
      result.snapshot.graph.invocations.filter((call) => call.name === "Template:Value"),
    ).toMatchObject([
      {
        outputs: [
          { start: 0, end: 2 },
          { start: 3, end: 5 },
        ],
      },
    ]);
    await compiler.dispose();
  });

  it("batches independent function arguments and waits for a switch match", async () => {
    const provider = countingProvider(
      {
        "Template:A": "abc",
        "Template:B": "a",
        "Template:C": "z",
        "Template:D": "2",
        "Template:E": "1",
        "Template:F": "x",
      },
      { many: true },
    );
    const compiler = createWikitextCompiler({ parser, provider });
    const source =
      "{{#replace:{{A}}|{{B}}|{{C}}}}/{{#titleparts:a/b/c|{{D}}|{{E}}}}/{{#switch:x|{{F}}|{{Unused}}|otherwise=yes|no}}";
    const result = await compiler.compile(compileInput(source), { failureMode: "throw" });
    expect(result.snapshot.source).toBe("zbc/A/b/yes");
    expect(provider.batchCalls).toEqual([
      ["Template:A", "Template:B", "Template:C", "Template:D", "Template:E", "Template:F"],
    ]);
    await compiler.dispose();
  });

  it("charges resumed calls before later siblings and keeps their final diagnostic IDs", async () => {
    const provider = countingProvider({
      "Template:A": "{{B}}",
      "Template:B": "b",
      "Template:C": "c",
    });
    const compiler = createWikitextCompiler({ parser, provider });
    const result = await compiler.compile(compileInput("{{A}}{{C}}{{C}}{{Missing}}"), {
      budget: { maxInvocations: 3 },
    });
    expect(result.snapshot.source).toBe("bc{{C}}{{Missing}}");
    expect(provider.getCalls).toEqual(["Template:A", "Template:C", "Template:B"]);
    expect(result.snapshot.diagnostics).toMatchObject([
      { code: "INVOCATION_BUDGET_EXCEEDED", invocationId: "call-4" },
    ]);
    expect(result.snapshot.graph.invocations.map((call) => call.id)).toEqual([
      "call-1",
      "call-2",
      "call-3",
      "call-4",
      "call-5",
    ]);
    await compiler.dispose();
  });

  it.each([
    ["{{B}}{{C}}", { maxInvocations: 3 }],
    ["{{!}}".repeat(10), { maxSegments: 12 }],
  ] as const)("does not commit speculative graph costs for %s", async (branch, limits) => {
    const provider = countingProvider({ "Template:A": "{{I}}", "Template:I": "i" });
    const compiler = createWikitextCompiler({ parser, provider, limits });
    const suffix = "{{#if:1|" + branch + "}}";
    const result = await compiler.compile(compileInput("{{A}}" + suffix), {
      budget: { maxInvocations: 2 },
    });
    expect(result.status).toBe("partial");
    expect(result.stats.invocationCount).toBe(3);
    expect(result.snapshot.source).toBe("i" + suffix);
    expect(provider.getCalls).toEqual(["Template:A", "Template:I"]);
    await compiler.dispose();
  });

  it("locates a strict invocation limit after resuming earlier calls", async () => {
    const provider = countingProvider({
      "Template:A": "{{I}}",
      "Template:I": "i",
      "Template:B": "b",
      "Template:C": "c",
    });
    const compiler = createWikitextCompiler({ parser, provider });
    await expect(
      compiler.compile(compileInput("{{A}}{{B}}{{C}}"), {
        failureMode: "throw",
        budget: { maxInvocations: 2 },
      }),
    ).rejects.toMatchObject({
      code: "EXPANSION_BUDGET_EXCEEDED",
      location: { start: 5, end: 10 },
    });
    await compiler.dispose();
  });

  it("checks strict depth after earlier calls have populated the argument cache", async () => {
    const provider = countingProvider({
      "Template:T": "{{#if:{{A}}|{{{1}}}}}{{#if:1|{{#if:1|{{{1}}}}}}}",
      "Template:A": "y",
    });
    const compiler = createWikitextCompiler({ parser, provider });
    const input = compileInput("{{T|{{!}}}}");
    const result = await compiler.compile(input, { failureMode: "throw", budget: { maxDepth: 4 } });
    expect(result.snapshot.source).toBe("||");
    expect(result.stats.invocationCount).toBe(8);
    await expect(
      compiler.compile(input, { failureMode: "throw", budget: { maxDepth: 3 } }),
    ).rejects.toMatchObject({ code: "EXPANSION_BUDGET_EXCEEDED" });
    await compiler.dispose();
  });

  it("abandons lookahead when an earlier output may change which calls fit", async () => {
    const provider = countingProvider({ "Template:A": "a".repeat(20) });
    const compiler = createWikitextCompiler({ parser, provider, limits: { maxInvocations: 3 } });
    const suffix = "{{#if:{{padleft:0|90|z}}|{{B}}}}";
    const result = await compiler.compile(compileInput("{{A}}" + suffix), {
      budget: { maxExpandedLength: 100 },
    });
    expect(result.status).toBe("partial");
    expect(result.snapshot.source).toBe("a".repeat(20) + suffix);
    expect(provider.getCalls).toEqual(["Template:A"]);
    await compiler.dispose();
  });

  it("keeps the same snapshots with call scanning and a full compiler adapter", async () => {
    const templates = {
      "Template:Name": "T",
      "Template:T": "<noinclude>skip</noinclude>== {{{1}}} ==\n[[Page|{{{1}}}]] {{Missing}}",
      "Template:Label": "<nowiki>{{Ignored}}</nowiki>",
    };
    const input = compileInput(
      "before\r\n{{ {{Name}}|{{Label}}}}\r\nafter {{#if:|{{Ignored}}|ok}} {{#titleparts:help:abc_d#x|1}}",
    );
    const results = await Promise.all(
      [parser, { ...parser, compile: parser.compile.bind(parser) }].map(async (adapter) => {
        const provider = countingProvider(templates, { many: true });
        const compiler = createWikitextCompiler({ parser: adapter, provider });
        const first = await compiler.compile(input, { retainSyntax: true });
        const warm = await compiler.compile(input, { retainSyntax: true });
        expect(warm.snapshot).toEqual(first.snapshot);
        expect(warm.stats.providerRequests).toBe(0);
        await compiler.dispose();
        return { snapshot: first.snapshot, batches: provider.batchCalls };
      }),
    );
    expect(results[0]).toEqual(results[1]);
  });

  it("splits raw title parts when the adapter provides no site rules", async () => {
    const compiler = createWikitextCompiler({
      parser: {
        ...parser,
        compile: parser.compile.bind(parser),
        resolveOptions: parser.resolveOptions.bind(parser),
      },
      provider: countingProvider({}),
    });
    const result = await compiler.compile(compileInput("{{#titleparts:help:abc_d#x|1}}"));
    expect(result.snapshot.source).toBe("help:abc_d#x");
    await compiler.dispose();
  });

  it("waits for dynamic keys and conditions before fetching a fallback", async () => {
    const provider = countingProvider({
      "Template:K": "{{{k|{{Unused}}}}}",
      "Template:Name": "k",
      "Template:Flag": "1",
    });
    const compiler = createWikitextCompiler({ parser, provider });
    const result = await compiler.compile(
      compileInput("{{K|{{Name}}=value}}{{#if:{{Flag}}|yes|{{Unused}}}}"),
      { failureMode: "throw", budget: { maxTemplates: 3 } },
    );
    expect(result.snapshot.source).toBe("valueyes");
    expect(result.snapshot.diagnostics).toEqual([]);
    expect(provider.getCalls).toEqual(["Template:K", "Template:Flag", "Template:Name"]);
    await compiler.dispose();
  });

  it("reports an unrelated unresolved dependency before starting a pending fetch", async () => {
    const provider = countingProvider({ "Template:T": "a" });
    const compiler = createWikitextCompiler({ parser, provider });
    await expect(
      compiler.compile(compileInput("{{T}}{{ {{{missing}}} }}"), {
        failureMode: "throw",
      }),
    ).rejects.toMatchObject({ code: "UNRESOLVED_DEPENDENCY" });
    expect(provider.getCalls).toEqual([]);
    await compiler.dispose();
  });

  it("caps diagnostics from the final evaluation and retains its invocation IDs", async () => {
    const compiler = createWikitextCompiler({
      parser,
      provider: countingProvider({ "Template:T": "{{U}}", "Template:U": "ok" }),
      limits: { maxDiagnostics: 1 },
    });
    const { snapshot } = await compiler.compile(compileInput("{{T}}{{Missing}}{{Other}}"));
    const missing = snapshot.graph.invocations.find((call) => call.name === "Template:Missing");
    expect(snapshot.diagnostics).toEqual([
      expect.objectContaining({ code: "TEMPLATE_NOT_FOUND", invocationId: missing?.id }),
    ]);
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

  it("charges calls when deciding whether equally long programs fit in the cache", async () => {
    const dense = "{{!}}".repeat(80);
    const provider = countingProvider({
      "Template:A": "x".repeat(dense.length),
      "Template:B": dense,
    });
    const compiler = createWikitextCompiler({ parser, provider, cache: { maxBytes: 8192 } });
    const input = compileInput("{{A}}{{B}}");
    const first = await compiler.compile(input);
    const next = await compiler.compile(input);
    expect(next.snapshot).toEqual(first.snapshot);
    expect(next.stats).toMatchObject({
      providerRequests: 0,
      programCacheHits: 1,
      programCompilations: 1,
    });
    expect(compiler.getStats().program.entries).toBe(1);
    await compiler.dispose();
  });

  it("also charges the page syntax tree before retaining the page program", async () => {
    const compile = vi.fn(parser.compile);
    const compiler = createWikitextCompiler({
      parser: { ...parser, compile },
      provider: countingProvider({}),
      cache: { maxBytes: 8192 },
    });
    const dense = "[[x]]".repeat(80);
    const plain = "x".repeat(dense.length);
    const run = () =>
      Promise.all([plain, dense].map((text) => compiler.compile(compileInput(text))));
    await run();
    compile.mockClear();
    await run();
    const pages = compile.mock.calls.filter(([, options]) =>
      options?.sourceId?.startsWith("normalized:"),
    );
    expect(pages.map(([text]) => text)).toEqual([dense]);
    await compiler.dispose();
  });
});

describe("compiler source graph", () => {
  it("counts only retained ranges and merged gaps after trimming a final newline", async () => {
    const provider = countingProvider({
      "Template:T":
        "<includeonly>a</includeonly>" +
        "<noinclude>x</noinclude>".repeat(100) +
        "<includeonly>\n</includeonly>",
    });
    const input = compileInput("{{T}}");
    const exact = createWikitextCompiler({ parser, provider, limits: { maxSegments: 6 } });
    const result = await exact.compile(input);
    expect(result.stats.segmentCount).toBe(6);
    expect(restoreWikitextSnapshot(serializeWikitextSnapshot(result.snapshot)).source).toBe("a");
    const over = createWikitextCompiler({ parser, provider, limits: { maxSegments: 5 } });
    await expect(over.compile(input)).rejects.toMatchObject({ code: "SOURCE_GRAPH_TOO_LARGE" });
    await Promise.all([exact.dispose(), over.dispose()]);
  });
  it("keeps zero-width occurrences at the boundaries of trimmed argument values", async () => {
    const provider = countingProvider({ "Template:E": "", "Template:T": "{{{k}}}{{{k}}}" });
    const compiler = createWikitextCompiler({ parser, provider });
    const { snapshot } = await compiler.compile(
      compileInput("{{T|k= {{E}} x{{E}}y {{E}} }}{{#if:1|  {{E}}  |}}"),
    );
    expect(snapshot.source).toBe("xyxy");
    expect(
      snapshot.graph.invocations
        .filter(({ name }) => name === "Template:E")
        .map(({ outputs }) => outputs.map(({ start, end }) => [start, end])),
    ).toEqual([
      [
        [0, 0],
        [2, 2],
      ],
      [
        [1, 1],
        [3, 3],
      ],
      [
        [2, 2],
        [4, 4],
      ],
      [[4, 4]],
    ]);
    await compiler.dispose();
  });

  it("bounds repeated zero-width marks even in a discarded condition", async () => {
    const provider = countingProvider({ "Template:D": "{{{1}}}".repeat(4), "Template:E": "" });
    const compiler = createWikitextCompiler({ parser, provider, limits: { maxSegments: 50 } });
    const options = { budget: { maxExpandedLength: 0 } };
    const result = await compiler.compile(compileInput("{{D|{{E}}}}"), options);
    expect(result.snapshot.source).toBe("");
    const empty = result.snapshot.graph.invocations.find((call) => call.name === "Template:E");
    expect(empty?.outputs).toHaveLength(4);
    expect(empty?.outputs.every(({ start, end }) => start === 0 && end === 0)).toBe(true);
    const repeated = "{{D|".repeat(5) + "{{E}}" + "}}".repeat(5);
    await expect(
      compiler.compile(compileInput("{{#if:" + repeated + "|x|}}"), options),
    ).rejects.toMatchObject({ code: "SOURCE_GRAPH_TOO_LARGE" });
    await compiler.dispose();
  });

  it("stops before requesting templates when there is no room for their invocation records", async () => {
    const provider = countingProvider({});
    const compiler = createWikitextCompiler({ parser, provider, limits: { maxInvocations: 1 } });
    await expect(compiler.compile(compileInput("{{T}}{{U}}"))).rejects.toMatchObject({
      code: "SOURCE_GRAPH_TOO_LARGE",
    });
    expect(provider.getCalls).toEqual([]);
    await compiler.dispose();
  });

  it("applies the segment limit during page and template normalization, including in preserve mode", async () => {
    const provider = countingProvider({ "Template:E": "", "Template:T": "a\r\nb" });
    const compiler = createWikitextCompiler({ parser, provider, limits: { maxSegments: 2 } });
    const result = await compiler.compile(compileInput("x"));
    expect(result.stats.segmentCount).toBe(2);
    // 空模板另需一条原文到有效正文的零宽复制关系。
    await expect(compiler.compile(compileInput("{{E}}"))).rejects.toMatchObject({
      code: "SOURCE_GRAPH_TOO_LARGE",
    });
    const exact = createWikitextCompiler({ parser, provider, limits: { maxSegments: 3 } });
    expect((await exact.compile(compileInput("{{E}}"))).stats.segmentCount).toBe(3);
    await exact.dispose();
    await expect(compiler.compile(compileInput("a\r\nb"))).rejects.toMatchObject({
      code: "SOURCE_GRAPH_TOO_LARGE",
    });
    await expect(compiler.compile(compileInput("{{T}}"))).rejects.toMatchObject({
      code: "SOURCE_GRAPH_TOO_LARGE",
    });
    await compiler.dispose();
  });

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

  it("discards diagnostics from the failed build before reporting the original page", async () => {
    const compiler = createWikitextCompiler({
      parser: {
        ...parser,
        build(program, options) {
          options?.diagnostics?.push({
            code: "CUSTOM",
            stage: "parse",
            severity: "warning",
            message: program.source,
          });
          if (program.source === "rejected") throw new Error("failed build");
          return parser.build(program, options);
        },
      },
      provider: countingProvider({ "Template:T": "rejected" }),
    });
    const result = await compiler.compile(compileInput("{{T}}"));
    expect(result.status).toBe("fallback");
    expect(result.snapshot.diagnostics).toMatchObject([
      { code: "FINAL_PARSE_FALLBACK" },
      { code: "CUSTOM", message: "{{T}}" },
    ]);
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
    const release = vi.fn();
    const compiler = createWikitextCompiler({
      parser,
      provider: {
        key: "test",
        open: () => ({ key: "test", release }) as unknown as WikitextTemplateSnapshot,
      },
    });
    await expect(compiler.compile(compileInput("x"))).rejects.toMatchObject({
      code: "INVALID_PROVIDER",
    });
    expect(release).toHaveBeenCalledTimes(1);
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
