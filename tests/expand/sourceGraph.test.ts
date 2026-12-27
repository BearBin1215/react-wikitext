import { describe, expect, it } from "vitest";
import {
  findRenderedNodes,
  findSourceByRole,
  getSourcePosition,
  getSpanText,
  mapSourceSpan,
  validateSourceGraph,
} from "react-wikitext/ast";
import { createSourceGraphBuilder } from "@/core/source/graph";
import { recordInvocations } from "@/expand/assemble";
import type { InvocationDraft } from "@/expand/evaluate";
import { parseWikitext } from "react-wikitext/parse";
import { compileWikitext } from "../helpers/expand";

const TEMPLATES = {
  "Template:Echo": "[{{{1}}}]",
  "Template:Filtered": "a<noinclude>x</noinclude>b",
};

describe("source graph normalization", () => {
  it("maps CRLF to LF at transform boundaries", () => {
    const snapshot = parseWikitext("a\r\nb");
    const input = findSourceByRole(snapshot.graph, "input")!;
    const normalized = findSourceByRole(snapshot.graph, "normalized")!;
    expect(normalized.text).toBe("a\nb");

    const forward = mapSourceSpan(
      snapshot.graph,
      { sourceId: input.id, start: 0, end: 3 },
      { targetSourceId: normalized.id },
    );
    expect(forward.coverage).toBe("complete");
    expect(forward.matches.map((match) => [match.to.start, match.to.end])).toEqual([
      [0, 1],
      [1, 2],
    ]);
    expect(forward.matches.every((match) => match.precision === "exact")).toBe(true);

    const backward = mapSourceSpan(
      snapshot.graph,
      { sourceId: normalized.id, start: 1, end: 2 },
      { targetSourceId: input.id },
    );
    // CRLF 折叠后只能按整个变换片段对应，不做比例插值。
    expect(backward.matches).toHaveLength(1);
    expect(backward.matches[0]).toMatchObject({
      to: { sourceId: input.id, start: 1, end: 3 },
      precision: "exact",
    });
  });

  it("handles raw CR positions and leaves half a CRLF unmapped", () => {
    const { graph, activeSourceId } = parseWikitext("a\rb\r\nc");
    const input = findSourceByRole(graph, "input")!;
    const span = { sourceId: input.id, start: 2, end: 5 };
    expect(getSourcePosition(graph, span)).toEqual({
      start: { offset: 2, line: 2, column: 1 },
      end: { offset: 5, line: 3, column: 1 },
    });
    const half = { ...span, start: 4 };
    expect(mapSourceSpan(graph, half, { targetSourceId: activeSourceId })).toEqual({
      matches: [],
      unmapped: [half],
      truncated: false,
      coverage: "none",
    });
    expect(getSpanText(graph, { ...span, start: 1.5 })).toBe("");
  });

  it("derives line and column from the owning source", () => {
    const snapshot = parseWikitext("one\ntwo");
    const normalized = findSourceByRole(snapshot.graph, "normalized")!;
    const position = getSourcePosition(snapshot.graph, {
      sourceId: normalized.id,
      start: 4,
      end: 7,
    });
    expect(position.start).toMatchObject({ line: 2, column: 1, offset: 4 });
    expect(position.end).toMatchObject({ line: 2, column: 4, offset: 7 });
  });
});

describe("expanded source mapping", () => {
  it("reads each output mark once across all invocations", () => {
    const drafts: InvocationDraft[] = Array.from({ length: 32 }, (_, index) => ({
      id: String(index),
      kind: "template",
      name: "T",
      scopeId: "root",
      sourceId: "page",
      start: index * 5,
      end: index * 5 + 5,
      status: "expanded",
    }));
    let visits = 0;
    const marks = Array.from({ length: 1024 }, (_, index) => ({
      get invocationId() {
        visits++;
        return drafts[index % drafts.length]!.id;
      },
      start: index,
      end: index + 1,
    }));
    const builder = createSourceGraphBuilder();
    recordInvocations(builder, drafts, marks, "expanded");
    expect(visits).toBe(marks.length);
    const { invocations } = builder.finalize();
    expect(invocations.map((call) => call.id)).toEqual(drafts.map((draft) => draft.id));
    expect(invocations.every((call) => call.outputs.length === 32)).toBe(true);
  });

  it("keeps repeated outputs, zero-width marks and calls used only for comparison distinct", async () => {
    const { snapshot } = await compileWikitext(
      "{{Repeat|{{Word}}|{{Empty}}}}{{#if:{{Flag}}|yes|no}}",
      {
        templates: {
          "Template:Repeat": "{{{1}}}/{{{2}}}:{{{1}}}/{{{2}}}",
          "Template:Word": "🌲",
          "Template:Empty": "",
          "Template:Flag": "1",
        },
      },
    );
    expect(snapshot.source).toBe("🌲/:🌲/yes");
    const { invocations, segments } = snapshot.graph;
    const span = (start: number, end: number) => ({
      sourceId: snapshot.activeSourceId,
      start,
      end,
    });
    const outputs = (name: string) => {
      const call = invocations.find((entry) => entry.name === "Template:" + name)!;
      const enclosing = segments
        .filter((part) => part.kind === "invocation" && part.invocationId === call.id)
        .map((part) => part.to);
      expect(enclosing).toEqual(call.outputs);
      return call.outputs;
    };
    expect(outputs("Word")).toEqual([span(0, 2), span(4, 6)]);
    expect(outputs("Empty")).toEqual([span(3, 3), span(7, 7)]);
    expect(outputs("Flag")).toEqual([]);
    const gap = mapSourceSpan(snapshot.graph, span(2, 4));
    expect(gap.matches.map((match) => getSpanText(snapshot.graph, match.to))).toEqual([
      "{{Repeat|{{Word}}|{{Empty}}}}",
    ]);
  });

  it("maps an enclosing call across all line endings without consuming a result per line", async () => {
    const text = "{{A|a=" + "🌲x\r\ny\r".repeat(80) + "}}Z";
    const { snapshot, inputSourceId } = await compileWikitext(text, {
      templates: { "Template:A": "y\n\n".repeat(80) },
    });
    const result = mapSourceSpan(
      snapshot.graph,
      { sourceId: snapshot.activeSourceId, start: 0, end: 1 },
      { limit: 1 },
    );
    expect(result).toMatchObject({
      matches: [
        {
          to: { sourceId: inputSourceId, start: 0, end: text.length - 1 },
          precision: "enclosing-invocation",
        },
      ],
      truncated: false,
      coverage: "complete",
    });
    const tail = { sourceId: inputSourceId, start: text.length - 1, end: text.length };
    const located = findRenderedNodes(snapshot, tail);
    expect(located.truncated).toBe(false);
    expect(located.nodes.length).toBeGreaterThan(0);
    expect(
      located.nodes.every((item) => item.precision === "exact" && item.span.start === tail.start),
    ).toBe(true);
  });

  it("keeps two uses of the same argument and fills only their gap with the invocation", async () => {
    const { snapshot } = await compileWikitext("{{A|x}}", {
      templates: { "Template:A": "{{{1}}}|{{{1}}}" },
    });
    const { graph, activeSourceId: sourceId } = snapshot;
    const span = { sourceId, start: 0, end: 3 };
    const mapped = mapSourceSpan(graph, span);
    expect(mapped.coverage).toBe("complete");
    expect(
      mapped.matches.map(({ from, to, precision }) => [
        from.start,
        from.end,
        getSpanText(graph, to),
        precision,
      ]),
    ).toEqual([
      [1, 2, "{{A|x}}", "enclosing-invocation"],
      [0, 1, "x", "exact"],
      [2, 3, "x", "exact"],
    ]);
    const exact = mapSourceSpan(graph, span, { includeCoarse: false });
    expect(exact.coverage).toBe("partial");
    expect(exact.unmapped).toEqual([{ sourceId, start: 1, end: 2 }]);
    expect(new Set(exact.matches.map((m) => m.occurrenceId)).size).toBe(2);
    expect(mapSourceSpan(graph, span, { limit: 1 })).toMatchObject({
      matches: [{ precision: "exact" }],
      truncated: true,
    });
  });

  it("prefers the exact argument at each step, even when the final hop is a call", async () => {
    const {
      snapshot: { graph },
    } = await compileWikitext("{{A|x}}", {
      templates: { "Template:A": "X{{B}}{{{1}}}Y", "Template:B": "b" },
    });
    const span = { sourceId: findSourceByRole(graph, "input")!.id, start: 4, end: 5 };
    const mapped = (title: string) => {
      const source = graph.sources.find(
        (entry) => entry.role === "template" && entry.title === title,
      )!;
      return mapSourceSpan(graph, span, { targetSourceId: source.id }).matches.map(({ to }) =>
        getSpanText(graph, to),
      );
    };
    expect(mapped("Template:A")).toEqual(["{{{1}}}"]);
    expect(mapped("Template:B")).toEqual([]);
  });

  it("deduplicates identical node locations before applying the node limit", async () => {
    const { snapshot } = await compileWikitext("{{A|x}}", {
      templates: { "Template:A": "{{{1}}}\n\n".repeat(12) },
    });
    const input = findSourceByRole(snapshot.graph, "input")!;
    const result = findRenderedNodes(
      snapshot,
      { sourceId: input.id, start: 0, end: 1 },
      { limit: 1 },
    );
    expect(result).toMatchObject({
      nodes: [{ nodeId: snapshot.ast.id, span: { start: 0, end: 7 } }],
      truncated: false,
    });
    const exact = findRenderedNodes(
      snapshot,
      { sourceId: input.id, start: 4, end: 5 },
      { includeCoarse: false },
    );
    expect(exact.nodes).toHaveLength(25);
    expect(new Set(exact.nodes.map((node) => node.nodeId)).size).toBe(25);
  });

  it("keeps coincident empty output occurrences separate", async () => {
    const {
      snapshot: { graph, activeSourceId },
    } = await compileWikitext("{{A|{{E}}}}", {
      templates: { "Template:A": "{{{1}}}{{{1}}}", "Template:E": "" },
    });
    const empty = graph.invocations.find((call) => call.name === "Template:E")!;
    const result = mapSourceSpan(graph, empty, { targetSourceId: activeSourceId });
    const uses = result.matches.filter((match) => match.invocationId === empty.id);
    expect(uses.map((match) => match.to)).toEqual(empty.outputs);
    expect(new Set(uses.map((match) => match.occurrenceId)).size).toBe(2);
  });

  it("rejects dangling and cyclic references and invalid exact relations", async () => {
    const {
      snapshot: { graph },
    } = await compileWikitext("{{A|x}}\r\n", { templates: { "Template:A": "[{{{1}}}]" } });
    validateSourceGraph(graph);
    const copy = graph.segments.find((s) => s.kind === "copy")!;
    const invocation = graph.segments.find((s) => s.kind === "invocation")!;
    const normalize = graph.segments.find((s) => s.kind === "normalize")!;
    for (const bad of [
      { ...copy, from: undefined },
      { ...copy, to: undefined },
      { ...copy, invocationId: "unknown" },
      { ...copy, occurrenceId: 123 },
      { ...invocation, precision: "exact" },
      { ...copy, to: { ...copy.to, end: 1 } },
      { ...normalize, from: copy.from },
      { ...normalize, kind: "copy" },
    ]) {
      expect(() => validateSourceGraph({ ...graph, segments: [bad] })).toThrow(
        expect.objectContaining({ code: "INVALID_DOCUMENT" }),
      );
    }
    const [parent, child] = graph.invocations;
    expect(() =>
      validateSourceGraph({ ...graph, invocations: [{ ...parent, parentId: child!.id }, child] }),
    ).toThrow(/cyclic/u);
    validateSourceGraph({ ...graph, invocations: [child, parent] });
  });

  it("never interpolates within a call that happens to have the same length as its output", async () => {
    const { snapshot } = await compileWikitext("{{A}}", { templates: { "Template:A": "abcde" } });
    const { graph, activeSourceId } = snapshot;
    const page = findSourceByRole(graph, "input")!;
    const mapping = (sourceId: string, targetSourceId: string) =>
      mapSourceSpan(graph, { sourceId, start: 1, end: 2 }, { targetSourceId });
    for (const result of [mapping(page.id, activeSourceId), mapping(activeSourceId, page.id)]) {
      expect(result.matches).toMatchObject([
        { to: { start: 0, end: 5 }, precision: "enclosing-invocation" },
      ]);
    }
  });

  it("searches beyond eight mapped fragments before applying the rendered node limit", () => {
    const text = "a\r\nb\r\nc\r\nd\r\ne\r\nf";
    const snapshot = parseWikitext(text);
    const input = findSourceByRole(snapshot.graph, "input")!;
    const span = { sourceId: input.id, start: text.length - 1, end: text.length };
    const found = findRenderedNodes(snapshot, span, { limit: 1 });
    expect(found).toMatchObject({
      nodes: [{ nodeId: snapshot.ast.id, span, precision: "exact" }],
      truncated: true,
    });
  });

  it("trims ASCII padding without losing spaces or nested invocation ranges", async () => {
    const value = "\u3000甲\u00a0";
    const source = `A{{#if:1| \t{{Echo|${value}}} \n|乙}}B`;
    const { snapshot } = await compileWikitext(source, {
      templates: { "Template:Echo": "{{{1}}}" },
    });
    expect(snapshot.source).toBe(`A${value}B`);
    const output = { sourceId: snapshot.activeSourceId, start: 1, end: 1 + value.length };
    const mapped = mapSourceSpan(snapshot.graph, output);
    expect(mapped.coverage).toBe("complete");
    expect(mapped.matches).toMatchObject([
      {
        precision: "exact",
        to: { start: source.indexOf(value), end: source.indexOf(value) + value.length },
      },
    ]);
    expect(snapshot.graph.invocations.map((call) => call.outputs)).toEqual([
      [output],
      [output],
      [output],
    ]);
  });

  it("expands parser functions inside file sizes without consuming following source", async () => {
    const source = "[[File:X.png|x{{#if:{{#expr:7>=6}}|373|323}}px]]\nafter";
    const result = await compileWikitext(source);
    expect(result.status).toBe("complete");
    expect(result.snapshot.source).toBe("[[File:X.png|x373px]]\nafter");
    const mapped = mapSourceSpan(result.snapshot.graph, {
      sourceId: result.snapshot.activeSourceId,
      start: result.snapshot.source.indexOf("after"),
      end: result.snapshot.source.length,
    });
    expect(mapped.coverage).toBe("complete");
    expect(mapped.matches).toHaveLength(1);
    expect(getSpanText(result.snapshot.graph, mapped.matches[0]!.to)).toBe("after");
    expect(mapped.matches[0]!.precision).toBe("exact");
  });

  it("expands consecutive empty arguments and keeps following argument mappings exact", async () => {
    const source = "{{T||a=|b=x|z}}";
    const result = await compileWikitext(source, {
      templates: {
        "Template:T": "[{{{1|default}}}][{{{a|default}}}][{{{b}}}][{{{2}}}][{{{missing|}}}]",
      },
    });
    const snapshot = result.snapshot;
    expect(snapshot.source).toBe("[][][x][z][]");
    expect(result.status).toBe("complete");
    for (const value of ["x", "z"]) {
      const start = snapshot.source.indexOf(value);
      const mapped = mapSourceSpan(snapshot.graph, {
        sourceId: snapshot.activeSourceId,
        start,
        end: start + 1,
      });
      expect(mapped.coverage).toBe("complete");
      expect(mapped.matches).toHaveLength(1);
      expect(mapped.matches[0]).toMatchObject({
        to: { start: source.indexOf(value), end: source.indexOf(value) + 1 },
        precision: "exact",
      });
      expect(getSpanText(snapshot.graph, mapped.matches[0]!.to)).toBe(value);
    }
  });

  it("maps argument output back to the page argument", async () => {
    const result = await compileWikitext("{{Echo|a}}{{Echo|b}}", { templates: TEMPLATES });
    const snapshot = result.snapshot;
    expect(snapshot.source).toBe("[a][b]");

    const first = mapSourceSpan(snapshot.graph, {
      sourceId: snapshot.activeSourceId,
      start: 1,
      end: 2,
    });
    expect(first.matches[0]?.to).toMatchObject({ start: 7, end: 8 });
    expect(first.matches[0]?.precision).toBe("exact");
    expect(getSpanText(snapshot.graph, first.matches[0]!.to)).toBe("a");

    const second = mapSourceSpan(snapshot.graph, {
      sourceId: snapshot.activeSourceId,
      start: 4,
      end: 5,
    });
    expect(second.matches[0]?.to).toMatchObject({ start: 17, end: 18 });
    expect(second.matches[0]?.precision).toBe("exact");
  });

  it("returns every occurrence of a repeated template without choosing one", async () => {
    const result = await compileWikitext("{{Echo|a}}{{Echo|b}}", { templates: TEMPLATES });
    const snapshot = result.snapshot;
    const effective = findSourceByRole(snapshot.graph, "effective")!;
    const opening = mapSourceSpan(
      snapshot.graph,
      { sourceId: effective.id, start: 0, end: 1 },
      { targetSourceId: snapshot.activeSourceId },
    );
    expect(opening.matches.map((match) => match.to.start)).toEqual([0, 3]);
    expect(opening.coverage).toBe("complete");
  });

  it("associates template body output with the page call at coarse precision", async () => {
    const result = await compileWikitext("{{Echo|a}}", { templates: TEMPLATES });
    const snapshot = result.snapshot;
    const located = mapSourceSpan(snapshot.graph, {
      sourceId: snapshot.activeSourceId,
      start: 0,
      end: 1,
    });
    expect(located.matches[0]?.to).toMatchObject({ start: 0, end: 10 });
    expect(located.matches).toHaveLength(1);
    expect(located.matches[0]?.precision).toBe("enclosing-invocation");
  });

  it.each(["\n", "\r\n"])(
    "tracks filtered template spans across %j normalization",
    async (newline) => {
      const { snapshot } = await compileWikitext("{{T}}", {
        templates: { "Template:T": `a<noinclude>x</noinclude>b${newline}c` },
      });
      const { graph } = snapshot;
      const template = findSourceByRole(graph, "template")!;
      const effective = findSourceByRole(graph, "effective")!;
      expect(effective.text).toBe("ab\nc");
      const mapped = mapSourceSpan(
        graph,
        { sourceId: template.id, start: 0, end: template.text.length },
        { targetSourceId: effective.id },
      );
      expect(mapped.coverage).toBe("partial");
      expect(mapped.unmapped).toEqual([{ sourceId: template.id, start: 1, end: 25 }]);
      expect(mapped.matches.map(({ from }) => getSpanText(graph, from)).join("")).toBe(
        `ab${newline}c`,
      );
      const reverse = mapSourceSpan(
        graph,
        { sourceId: effective.id, start: 0, end: effective.text.length },
        { targetSourceId: template.id },
      );
      expect(reverse.coverage).toBe("complete");
      expect(reverse.matches.map(({ from, to }) => [from, to])).toEqual(
        mapped.matches.map(({ from, to }) => [to, from]),
      );
      if (newline === "\r\n") {
        expect(
          mapped.matches.map(({ from, to }) => [from.start, from.end, to.start, to.end]),
        ).toEqual([
          [0, 1, 0, 1],
          [25, 26, 1, 2],
          [26, 28, 2, 3],
          [28, 29, 3, 4],
        ]);
      }
    },
  );

  it("maps selected text around hidden and empty onlyinclude segments", async () => {
    const source =
      "x<onlyinclude>甲<noinclude>删</noinclude>乙</onlyinclude>" +
      "<onlyinclude><noinclude>删</noinclude></onlyinclude>" +
      "<onlyinclude><includeonly>丙</includeonly>\r\n</onlyinclude>y";
    const { snapshot } = await compileWikitext("{{T}}", { templates: { "Template:T": source } });
    expect(snapshot.source).toBe("甲乙丙");
    const { graph } = snapshot;
    const template = findSourceByRole(graph, "template")!;
    const effective = findSourceByRole(graph, "effective")!;
    const mapped = mapSourceSpan(
      graph,
      { sourceId: effective.id, start: 0, end: effective.text.length },
      { targetSourceId: template.id },
    );
    expect(mapped.coverage).toBe("complete");
    expect(mapped.matches.map(({ to }) => to.start)).toEqual(
      [...snapshot.source].map((char) => source.indexOf(char)),
    );
    expect(mapped.matches.every((match) => match.precision === "exact")).toBe(true);
  });

  it("keeps include deletions unmapped", async () => {
    const result = await compileWikitext("{{Filtered}}", { templates: TEMPLATES });
    const snapshot = result.snapshot;
    const template = findSourceByRole(snapshot.graph, "template")!;
    const effective = findSourceByRole(snapshot.graph, "effective")!;
    expect(effective.text).toBe("ab");
    const removedStart = template.text.indexOf("x");
    const removed = mapSourceSpan(
      snapshot.graph,
      { sourceId: template.id, start: removedStart, end: removedStart + 1 },
      { targetSourceId: effective.id },
    );
    expect(removed.coverage).toBe("none");
    expect(removed.matches).toHaveLength(0);

    const kept = mapSourceSpan(
      snapshot.graph,
      { sourceId: effective.id, start: 1, end: 2 },
      { targetSourceId: template.id },
    );
    expect(getSpanText(snapshot.graph, kept.matches[0]!.to)).toBe("b");
  });

  it("marks function results as coarse instead of exact", async () => {
    const result = await compileWikitext("{{#len:abc}}");
    const snapshot = result.snapshot;
    expect(snapshot.source).toBe("3");
    const located = mapSourceSpan(snapshot.graph, {
      sourceId: snapshot.activeSourceId,
      start: 0,
      end: 1,
    });
    expect(located.matches[0]?.precision).toBe("enclosing-invocation");
    // 粗粒度关联覆盖整段可见输出，但仍不能当作精确映射。
    expect(located.coverage).toBe("complete");
  });

  it("locates rendered nodes and finds nodes by source range", async () => {
    const result = await compileWikitext("text", {});
    const snapshot = result.snapshot;
    const paragraph = snapshot.ast.children[0]!;
    const located = findRenderedNodes(snapshot, {
      sourceId: snapshot.activeSourceId,
      start: 0,
      end: 4,
    });
    expect(located.nodes.map((node) => node.nodeId)).toContain(paragraph.id);
    expect(located.nodes[0]?.span).toMatchObject({ start: 0, end: 4 });
  });
});
