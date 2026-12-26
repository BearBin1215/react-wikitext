import { describe, expect, it, vi } from "vitest";
import { flattenNodes, getSpanText } from "@/ast";
import { WikitextExpandError, type WikitextTemplateRequest } from "@/expand";
import { createWikiparser, type WikitextParser } from "@/parse";
import {
  compileWikitext,
  type TestCompileOptions,
  templateProvider,
  parserThrowingOn,
} from "../helpers/expand";

async function expectExpandError(
  source: string,
  templates: Record<string, string>,
  options: Partial<TestCompileOptions> = {},
): Promise<WikitextExpandError> {
  try {
    await compileWikitext(source, { templates, ...options });
  } catch (error) {
    expect(error).toBeInstanceOf(WikitextExpandError);
    return error as WikitextExpandError;
  }
  throw new Error("Expected expansion to fail.");
}

describe("source and resolver failures", () => {
  it("propagates original parse failures as WikitextParseError", async () => {
    await expect(
      compileWikitext("{{T}}", { parseOptions: { maxSourceLength: 2 } }),
    ).rejects.toMatchObject({ name: "WikitextParseError", code: "SOURCE_TOO_LONG" });
    await expect(compileWikitext(42 as unknown as string)).rejects.toMatchObject({
      name: "WikitextExpandError",
      code: "INVALID_EXPAND_OPTIONS",
    });
  });

  it("preserves missing templates and records a diagnostic", async () => {
    const result = await compileWikitext("a{{Missing}}b");
    expect(result.snapshot.source).toBe("a{{Missing}}b");
    expect(result.status).toBe("partial");
    expect(
      result.snapshot.graph.invocations.find((call) => call.parentId === undefined),
    ).toMatchObject({
      kind: "template",
      name: "Template:Missing",
      status: "preserved",
    });
    expect(result.snapshot.diagnostics[0]).toMatchObject({
      code: "TEMPLATE_NOT_FOUND",
      templateTitle: "Template:Missing",
    });
    await expect(compileWikitext("{{Missing}}", { failureMode: "throw" })).rejects.toMatchObject({
      code: "TEMPLATE_NOT_FOUND",
      templateTitle: "Template:Missing",
    });
  });

  it("treats an empty string as a valid template", async () => {
    const result = await compileWikitext("a{{Empty}}b", {
      templates: { "Template:Empty": "" },
    });
    expect(result.snapshot.source).toBe("ab");
    expect(result.status).toBe("complete");
    expect(
      result.snapshot.graph.invocations.find((call) => call.parentId === undefined),
    ).toMatchObject({
      status: "expanded",
      outputs: [{ start: 1, end: 1 }],
    });
  });

  it("handles resolver exceptions and non-string results", async () => {
    const failure = new Error("network down");
    const thrown = await compileWikitext("{{T}}", {
      provider: templateProvider(() => {
        throw failure;
      }),
    });
    expect(thrown.snapshot.source).toBe("{{T}}");
    expect(thrown.status).toBe("partial");
    expect(
      thrown.snapshot.graph.invocations.find((call) => call.parentId === undefined)?.status,
    ).toBe("preserved");
    expect(thrown.snapshot.diagnostics[0]).toMatchObject({
      code: "TEMPLATE_RESOLVE_FAILED",
      templateTitle: "Template:T",
    });
    const rejected = await compileWikitext("{{T}}", {
      provider: templateProvider(async () => {
        throw failure;
      }),
    });
    expect(rejected.snapshot.source).toBe("{{T}}");
    expect(rejected.snapshot.diagnostics[0]?.code).toBe("TEMPLATE_RESOLVE_FAILED");
    const invalid = await compileWikitext("{{T}}", {
      provider: templateProvider(() => ({ title: "Template:T", source: 1 as never })),
    });
    expect(invalid.snapshot.source).toBe("{{T}}");
    expect(
      invalid.snapshot.graph.invocations.find((call) => call.parentId === undefined)?.status,
    ).toBe("preserved");
    expect(invalid.snapshot.diagnostics[0]?.code).toBe("TEMPLATE_RESOLVE_FAILED");
    const strict = await expectExpandError(
      "{{T}}",
      {},
      {
        failureMode: "throw",
        provider: templateProvider(() => {
          throw failure;
        }),
      },
    );
    expect(strict.code).toBe("TEMPLATE_RESOLVE_FAILED");
    expect(strict.cause).toBe(failure);
  });

  it("reports template source length and parse failures", async () => {
    const tooLong = await compileWikitext("{{T}}", {
      templates: { "Template:T": "01234567890" },
      parseOptions: { maxSourceLength: 10 },
    });
    expect(tooLong.snapshot.source).toBe("{{T}}");
    expect(
      tooLong.snapshot.graph.invocations.find((call) => call.parentId === undefined)?.status,
    ).toBe("preserved");
    expect(tooLong.snapshot.diagnostics[0]?.code).toBe("TEMPLATE_PARSE_FAILED");
    const parseFailure = await compileWikitext("{{T}}", {
      templates: { "Template:T": "BAD" },
      parser: parserThrowingOn("BAD"),
    });
    expect(parseFailure.snapshot.source).toBe("{{T}}");
    expect(
      parseFailure.snapshot.graph.invocations.find((call) => call.parentId === undefined)?.status,
    ).toBe("preserved");
    expect(parseFailure.snapshot.diagnostics[0]?.code).toBe("TEMPLATE_PARSE_FAILED");
    await expect(
      compileWikitext("{{T}}", {
        templates: { "Template:T": "BAD" },
        parser: parserThrowingOn("BAD"),
        failureMode: "throw",
      }),
    ).rejects.toMatchObject({ code: "TEMPLATE_PARSE_FAILED", templateTitle: "Template:T" });
  });

  it("normalizes CRLF in template source", async () => {
    const result = await compileWikitext("{{T}}", {
      templates: { "Template:T": "a\r\nb" },
    });
    expect(result.snapshot.source).toBe("a\nb");
  });
});

describe("unsupported calls and loops", () => {
  it("handles malformed UTF-16 in urlencode through the configured failure mode", async () => {
    const source = "{{urlencode:" + String.fromCharCode(0xd800) + "}}";
    const result = await compileWikitext(source);
    expect(result.snapshot.source).toBe(source);
    expect(result.snapshot.diagnostics).toMatchObject([{ code: "UNSUPPORTED_CALL" }]);
    await expect(compileWikitext(source, { failureMode: "throw" })).rejects.toMatchObject({
      code: "UNSUPPORTED_CALL",
      location: { start: 0, end: source.length },
    });
  });

  it("preserves unsupported parser functions, magic words and modifiers", async () => {
    const sources = ["{{#time:x}}", "{{PAGENAME}}", "{{ns:1}}"];
    const results = await Promise.all(sources.map((source) => compileWikitext(source)));
    for (const [index, source] of sources.entries()) {
      const result = results[index]!;
      expect(result.snapshot.source).toBe(source);
      expect(
        result.snapshot.graph.invocations.find((call) => call.parentId === undefined),
      ).toMatchObject({
        kind: "parserFunction",
        status: "preserved",
      });
      expect(result.snapshot.diagnostics[0]?.code).toBe("UNSUPPORTED_CALL");
    }
    const substitution = await compileWikitext("{{subst:Tpl}}");
    expect(substitution.snapshot.source).toBe("{{subst:Tpl}}");
    expect(
      substitution.snapshot.graph.invocations.find((call) => call.parentId === undefined),
    ).toMatchObject({
      kind: "template",
      status: "preserved",
    });
    expect(substitution.snapshot.diagnostics[0]?.code).toBe("UNSUPPORTED_CALL");
    const dynamic = await compileWikitext("{{subst:{{Missing}}}}", {
      provider: templateProvider(() => {
        throw new Error("resolver must not run");
      }),
    });
    expect(dynamic.snapshot.source).toBe("{{subst:{{Missing}}}}");
    expect(dynamic.snapshot.diagnostics.map((item) => item.code)).toEqual(["UNSUPPORTED_CALL"]);
  });

  it("detects direct and indirect loops while allowing repeated siblings", async () => {
    const templates = {
      "Template:Echo": "{{{1}}}",
      "Template:Self": "{{Self}}",
      "Template:A": "{{B}}",
      "Template:B": "{{A}}",
    };
    const direct = await compileWikitext("{{Self}}", { templates });
    expect(direct.snapshot.diagnostics[0]?.code).toBe("TEMPLATE_LOOP");
    expect(direct.status).toBe("partial");
    const indirect = await compileWikitext("{{A}}", { templates });
    expect(indirect.snapshot.diagnostics[0]?.code).toBe("TEMPLATE_LOOP");
    const siblings = await compileWikitext("{{Echo|a}}{{Echo|b}}", { templates });
    expect(siblings.snapshot.source).toBe("ab");
    expect(siblings.status).toBe("complete");
  });

  it("throws in strict mode for unsupported calls and loops", async () => {
    expect((await expectExpandError("{{#time:x}}", {}, { failureMode: "throw" })).code).toBe(
      "UNSUPPORTED_CALL",
    );
    expect(
      (
        await expectExpandError(
          "{{Self}}",
          { "Template:Self": "{{Self}}" },
          { failureMode: "throw" },
        )
      ).code,
    ).toBe("TEMPLATE_LOOP");
  });
});

describe("budgets", () => {
  const chain = {
    "Template:Chain1": "{{Chain2}}",
    "Template:Chain2": "{{Chain3}}",
    "Template:Chain3": "end",
  };

  it("limits evaluation depth", async () => {
    const result = await compileWikitext("{{Chain1}}", {
      templates: chain,
      budget: { maxDepth: 2 },
    });
    expect(result.snapshot.source).toBe("{{Chain3}}");
    expect(result.status).toBe("partial");
    expect(result.snapshot.diagnostics[0]?.code).toBe("DEPTH_BUDGET_EXCEEDED");
    const strict = await expectExpandError("{{Chain1}}", chain, {
      failureMode: "throw",
      budget: { maxDepth: 2 },
    });
    expect(strict.code).toBe("EXPANSION_BUDGET_EXCEEDED");
  });

  it("limits total invocations", async () => {
    const result = await compileWikitext("{{Echo|a}}{{Echo|b}}", {
      templates: { "Template:Echo": "{{{1}}}" },
      budget: { maxInvocations: 1 },
    });
    expect(result.snapshot.source).toBe("{{{1}}}{{Echo|b}}");
    expect(
      result.snapshot.graph.invocations
        .filter((call) => call.parentId === undefined)
        .map((record) => record.status),
    ).toEqual(["expanded", "preserved"]);
    expect(result.snapshot.diagnostics[0]?.code).toBe("INVOCATION_BUDGET_EXCEEDED");
    const two = await compileWikitext("{{Echo|a}}{{Echo|b}}", {
      templates: { "Template:Echo": "{{{1}}}" },
      budget: { maxInvocations: 2 },
    });
    expect(two.snapshot.source).toBe("a{{Echo|b}}");
    expect(
      two.snapshot.graph.invocations
        .filter((call) => call.parentId === undefined)
        .map((record) => record.status),
    ).toEqual(["expanded", "preserved"]);
  });

  it("limits the expanded length without exceeding the final source", async () => {
    const result = await compileWikitext("{{Long}}", {
      templates: { "Template:Long": "0123456789" },
      budget: { maxExpandedLength: 8 },
    });
    expect(result.snapshot.source).toBe("{{Long}}");
    expect(
      result.snapshot.graph.invocations.find((call) => call.parentId === undefined)?.status,
    ).toBe("preserved");
    expect(result.snapshot.diagnostics[0]?.code).toBe("LENGTH_BUDGET_EXCEEDED");
    const thrown = await expectExpandError(
      "{{Long}}",
      { "Template:Long": "0123456789" },
      { budget: { maxExpandedLength: 5 } },
    );
    expect(thrown.code).toBe("EXPANSION_TOO_LARGE");
  });

  it.each(["{{padleft:x|256|y}}", "{{#replace:aaaa|a|" + "b".repeat(32) + "}}"])(
    "preserves or rejects %s when the generated result exceeds its budget",
    async (source) => {
      const budget = { maxExpandedLength: 64 };
      const result = await compileWikitext(source, { budget });
      expect(result.status).toBe("partial");
      expect(result.snapshot.source).toBe(source);
      const [call] = result.snapshot.graph.invocations;
      expect(call).toMatchObject({ status: "preserved", reason: "LENGTH_BUDGET_EXCEEDED" });
      const location = { sourceId: call!.sourceId, start: 0, end: source.length };
      expect(result.snapshot.diagnostics).toMatchObject([
        { code: "LENGTH_BUDGET_EXCEEDED", invocationId: call!.id, location },
      ]);
      expect(
        result.snapshot.graph.segments.find((part) => part.invocationId === call!.id),
      ).toMatchObject({ precision: "exact", from: location });
      await expect(compileWikitext(source, { failureMode: "throw", budget })).rejects.toMatchObject(
        {
          code: "EXPANSION_BUDGET_EXCEEDED",
          location,
        },
      );
    },
  );

  it("charges nested arguments and earlier calls before generating text", async () => {
    const pad = "{{padright:x|62|{{#lc:A}}}}";
    const source = "{{#uc:a}}" + pad;
    const exact = await compileWikitext(source, { budget: { maxExpandedLength: 64 } });
    expect(exact.snapshot.source).toBe("Ax" + "a".repeat(61));
    const over = await compileWikitext(source + "{{!}}", { budget: { maxExpandedLength: 63 } });
    expect(over.snapshot.source).toBe("A" + pad + "{{!}}");
    expect(over.snapshot.graph.invocations).toMatchObject([
      { status: "expanded" },
      { status: "preserved", reason: "LENGTH_BUDGET_EXCEEDED" },
      { status: "expanded" },
      { status: "preserved", reason: "LENGTH_BUDGET_EXCEEDED" },
    ]);
    expect(over.snapshot.diagnostics).toHaveLength(1);
  });

  it("counts implicit newlines and skips unevaluated branches", async () => {
    const source = "{{!}}{{padleft:x|32|*}}";
    const exact = await compileWikitext(source, { budget: { maxExpandedLength: 34 } });
    expect(exact.snapshot.source).toBe("|\n" + "*".repeat(31) + "x");
    const over = await compileWikitext(source, { budget: { maxExpandedLength: 33 } });
    expect(over.snapshot.source).toBe("|{{padleft:x|32|*}}");
    const lazy = await compileWikitext("{{#if:1|ok|{{padleft:x|256|y}}}}", {
      failureMode: "throw",
      budget: { maxExpandedLength: 2 },
    });
    expect(lazy.snapshot.source).toBe("ok");
    expect(lazy.snapshot.graph.invocations).toHaveLength(1);
  });

  it("validates budget options before parsing", async () => {
    const invalidOptions = [
      { budget: { maxDepth: 0 } },
      { budget: { maxInvocations: -1 } },
      { budget: { maxExpandedLength: 1.5 } },
      { parseOptions: { maxSourceLength: -1 } },
    ];
    const base = createWikiparser();
    const compile = vi.fn(base.compile);
    const parser = { ...base, compile };
    await Promise.all(
      invalidOptions.map((options) =>
        expect(compileWikitext("x", { ...options, parser })).rejects.toMatchObject({
          code: "INVALID_EXPAND_OPTIONS",
        }),
      ),
    );
    expect(compile).not.toHaveBeenCalled();
  });
});

describe("final parse fallback", () => {
  const templates = { "Template:A": "x", "Template:B": "y" };

  it("returns the original snapshot when the expanded source cannot be parsed", async () => {
    const result = await compileWikitext("{{A}}{{B}}", {
      templates,
      parser: parserThrowingOn("xy"),
    });
    expect(result.status).toBe("fallback");
    expect(result.snapshot.source).toBe("{{A}}{{B}}");
    expect(
      flattenNodes(result.snapshot.ast).filter((node) => node.type === "template"),
    ).toHaveLength(2);
    // 回退不改写尝试展开的调用状态与输出范围，只把活动快照换成原文。
    expect(
      result.snapshot.graph.invocations
        .filter((call) => call.parentId === undefined)
        .map((record) => record.status),
    ).toEqual(["expanded", "expanded"]);
    // 尝试展开的输出范围指向被放弃的展开文本（"xy"），不会被改回原始调用范围。
    expect(
      result.snapshot.graph.invocations
        .filter((call) => call.parentId === undefined)
        .map((call) => call.outputs),
    ).toMatchObject([[{ start: 0, end: 1 }], [{ start: 1, end: 2 }]]);
    const fallback = result.snapshot.diagnostics.at(-1);
    expect(fallback).toMatchObject({ code: "FINAL_PARSE_FALLBACK", stage: "expand" });
    // 失败位置指向被放弃的展开源，而不是当前活动源码。
    expect(fallback?.location?.sourceId).toMatch(/^expanded:/u);
  });

  it("throws when the fallback snapshot exceeds the expanded length limit", async () => {
    const thrown = await expectExpandError("{{A}}{{B}}", templates, {
      budget: { maxExpandedLength: 2 },
      parser: parserThrowingOn("xy"),
    });
    expect(thrown.code).toBe("EXPANSION_TOO_LARGE");
  });

  it("throws in strict mode when final parsing fails", async () => {
    const thrown = await expectExpandError("{{A}}{{B}}", templates, {
      failureMode: "throw",
      parser: parserThrowingOn("xy"),
    });
    expect(thrown.code).toBe("FINAL_PARSE_FAILED");
  });

  it("rejects incompatible parsers that omit the syntax tree", async () => {
    const base = createWikiparser();
    const incompatible: WikitextParser = {
      name: "no-syntax",
      version: "1.0.0",
      key: "no-syntax@1.0.0",
      resolveOptions: (options) => base.resolveOptions(options),
      compile(source, compileOptions) {
        const program = base.compile(source, compileOptions);
        return { ...program, syntax: { type: "root" } as never };
      },
      build(program, buildOptions) {
        return base.build(program, buildOptions);
      },
      parse(source, options) {
        return base.parse(source, options);
      },
    };
    await expect(compileWikitext("x", { parser: incompatible })).rejects.toMatchObject({
      code: "INCOMPATIBLE_PARSER",
    });
  });
});

describe("cancellation", () => {
  it("rejects before parsing when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(compileWikitext("x", { signal: controller.signal })).rejects.toMatchObject({
      code: "ABORTED",
    });
  });

  it("forwards cancellation to the provider when the only subscriber leaves", async () => {
    const controller = new AbortController();
    let settle: ((value: string | null) => void) | undefined;
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    let seenSignal: AbortSignal | undefined;
    const promise = compileWikitext("{{T}}", {
      signal: controller.signal,
      provider: templateProvider(async (title, request) => {
        seenSignal = request.signal;
        started?.();
        const source = await new Promise<string | null>((resolve) => {
          settle = resolve;
        });
        return source === null ? null : { title, source };
      }),
    });
    await startedPromise;
    expect(seenSignal?.aborted).toBe(false);
    const reason = new Error("stop");
    controller.abort(reason);
    const error = await promise.catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: "ABORTED", cause: reason });
    expect(seenSignal?.aborted).toBe(true);
    expect(seenSignal?.reason).toBe(reason);
    settle?.("late");
    await Promise.resolve();
  });
});

describe("coordinates and snapshots", () => {
  it("normalizes CRLF and keeps UTF-16 ranges", async () => {
    const result = await compileWikitext("{{Echo|😀}}\r\n{{Echo|中}}", {
      templates: { "Template:Echo": "{{{1}}}" },
    });
    expect(result.snapshot.source).toBe("😀\n中");
    expect(
      result.snapshot.graph.invocations
        .filter((call) => call.parentId === undefined)
        .map((record) => [record.start, record.end]),
    ).toEqual([
      [0, 11],
      [12, 22],
    ]);
    expect(
      result.snapshot.graph.invocations
        .filter((call) => call.parentId === undefined)
        .map((record) => record.outputs),
    ).toMatchObject([[{ start: 0, end: 2 }], [{ start: 3, end: 4 }]]);
  });

  it("keeps syntax trees internal unless retainSyntax is requested", async () => {
    const plain = await compileWikitext("x");
    expect(plain.snapshot.syntax).toBeUndefined();
    expect(plain.snapshot.meta.retainSyntax).toBe(false);
    const retained = await compileWikitext("x", {
      retainSyntax: true,
    });
    expect(retained.snapshot.syntax).toBeDefined();
    expect(retained.snapshot.meta.retainSyntax).toBe(true);
  });

  it("passes pageName, callerTitle and source location to the provider", async () => {
    const requests: WikitextTemplateRequest[] = [];
    const result = await compileWikitext("{{Outer}}", {
      pageName: "Demo",
      provider: templateProvider((title, request) => {
        requests.push(request);
        return { title, source: title === "Template:Outer" ? "{{Inner}}" : "ok" };
      }),
    });
    expect(requests[0]).toMatchObject({
      title: "Template:Outer",
      pageName: "Demo",
      location: { start: 0, end: 9 },
    });
    expect(requests[0]?.callerTitle).toBeUndefined();
    expect(requests[1]).toMatchObject({
      title: "Template:Inner",
      pageName: "Demo",
      callerTitle: "Template:Outer",
      location: { start: 0, end: 9 },
    });
    expect(getSpanText(result.snapshot.graph, requests[0]!.location)).toBe("{{Outer}}");
    expect(getSpanText(result.snapshot.graph, requests[1]!.location)).toBe("{{Inner}}");
  });
});
