import { describe, expect, it } from "vitest";
import {
  findRenderedNodes,
  findSourceByRole,
  getSourcePosition,
  getSpanText,
  mapSourceSpan,
} from "@/ast";
import { parseWikitext } from "@/parse";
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
