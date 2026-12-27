import { describe, expect, it } from "vitest";
import {
  mapSourceSpan,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
} from "react-wikitext/ast";
import { compileWikitext } from "../helpers/expand";

describe("generated line endings", () => {
  it.each(["%0D%0A", "%0D", "%0A"])(
    "normalizes %s before measuring the output",
    async (encoded) => {
      const call = "{{#urldecode:" + encoded + "}}";
      const { snapshot, inputSourceId } = await compileWikitext(call + "x", {
        retainSyntax: true,
        budget: { maxExpandedLength: 2 },
      });
      const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(snapshot));
      expect(restored.source).toBe("\nx");
      expect(restored.syntax?.range).toEqual([0, 2]);
      const { graph, activeSourceId: sourceId } = restored;
      expect(graph.invocations[0]?.outputs).toEqual([{ sourceId, start: 0, end: 1 }]);
      expect(mapSourceSpan(graph, { sourceId, start: 1, end: 2 }).matches).toMatchObject([
        {
          precision: "exact",
          to: { sourceId: inputSourceId, start: call.length, end: call.length + 1 },
        },
      ]);
    },
  );

  it("keeps a following literal newline separate from a generated carriage return", async () => {
    const call = "{{#urldecode:%0D}}";
    const { snapshot, inputSourceId } = await compileWikitext(call + "\r\nx", {
      retainSyntax: true,
    });
    const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(snapshot));
    expect(restored.source).toBe("\n\nx");
    const { graph, activeSourceId: sourceId } = restored;
    expect(mapSourceSpan(graph, { sourceId, start: 1, end: 2 }).matches).toMatchObject([
      {
        precision: "exact",
        to: { sourceId: inputSourceId, start: call.length, end: call.length + 2 },
      },
    ]);
  });

  it("preserves separate calls and measures nested function arguments in LF text", async () => {
    const { snapshot } = await compileWikitext(
      "{{#urldecode:%0D}}{{#urldecode:%0A}}{{#len:a{{#urldecode:%0D%0A}}b}}",
    );
    expect(snapshot.source).toBe("\n\n3");
    expect(snapshot.graph.invocations.map((call) => call.outputs)).toMatchObject([
      [{ start: 0, end: 1 }],
      [{ start: 1, end: 2 }],
      [{ start: 2, end: 3 }],
      [],
    ]);
  });
});

describe("evaluation depth and retained calls", () => {
  it("keeps nested markup in separate templates off the call stack", async () => {
    const count = 12;
    const depth = 320;
    const templates = new Map<string, string>();
    for (let i = 0; i < count; i++) {
      const inner = i + 1 < count ? `{{T${i + 1}}}` : "ok";
      const condition = "[[File:a.png|".repeat(depth) + inner + "]]".repeat(depth);
      templates.set(`Template:T${i}`, `{{#if:${condition}|yes|no}}`);
    }
    const result = await compileWikitext("{{T0}}", { templates });
    expect(result.status).toBe("complete");
    expect(result.snapshot.source).toBe("yes");
    expect(result.snapshot.graph.invocations).toHaveLength(2 * count);
  });

  it("records all occurrences when a depth-limited argument is trimmed and reused", async () => {
    const { snapshot } = await compileWikitext("a{{T|v= {{Z}} }}z", {
      templates: { "Template:T": "{{{v}}}/{{{v}}}" },
      budget: { maxDepth: 2 },
    });
    expect(snapshot.source).toBe("a{{Z}}/{{Z}}z");
    const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(snapshot));
    const call = restored.graph.invocations.find((item) => item.name === "Template:Z")!;
    expect(call).toMatchObject({ status: "preserved", reason: "DEPTH_BUDGET_EXCEEDED" });
    const sourceId = snapshot.activeSourceId;
    expect(call.outputs).toEqual([
      { sourceId, start: 1, end: 6 },
      { sourceId, start: 7, end: 12 },
    ]);
    const segments = restored.graph.segments.filter(
      (segment) => segment.invocationId === call.id && segment.kind === "invocation",
    );
    expect(segments.map((segment) => segment.to)).toEqual(call.outputs);
  });

  it.each([
    [{ maxInvocations: 0 }, "INVOCATION_BUDGET_EXCEEDED"],
    [{ maxExpandedLength: 7 }, "LENGTH_BUDGET_EXCEEDED"],
  ] as const)("records visible original text after %j is exhausted", async (budget, reason) => {
    const { snapshot } = await compileWikitext("a{{T}}z", {
      templates: { "Template:T": "12345678" },
      budget,
    });
    expect(snapshot.source).toBe("a{{T}}z");
    expect(snapshot.graph.invocations).toMatchObject([
      {
        status: "preserved",
        reason,
        outputs: [{ sourceId: snapshot.activeSourceId, start: 1, end: 6 }],
      },
    ]);
  });

  it("omits the inner mark when an unresolved condition preserves the entire outer call", async () => {
    const source = "a{{#if:{{Z}}|yes|no}}z";
    const { snapshot } = await compileWikitext(source, { budget: { maxDepth: 1 } });
    expect(snapshot.source).toBe(source);
    expect(snapshot.graph.invocations).toMatchObject([
      { name: "if", outputs: [{ start: 1, end: source.length - 1 }] },
      { name: "Template:Z", reason: "DEPTH_BUDGET_EXCEEDED", outputs: [] },
    ]);
  });
});
