import { describe, expect, it } from "vitest";
import {
  findRenderedNodes,
  findSourceByRole,
  flattenNodes,
  getSourceText,
  locateRenderedNode,
  mapSourceSpan,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
  toPlainText,
  type WikitextNode,
  type WikitextParsedSnapshot,
} from "react-wikitext/ast";
import { createLineIndex } from "@/core/source/position";
import { createWikitextCompiler } from "react-wikitext/expand";
import { createWikiparser } from "react-wikitext/parse";
import { compileWikitext, templateProvider } from "../helpers/expand";
import { parse } from "../helpers/parse";
import { configWithHtmlTags, MINIMUM_CONFIG, ZH_CONFIG } from "../helpers/configs";

function spanOf(node: WikitextNode | undefined): readonly [number, number] | undefined {
  return node?.origin ? [node.origin.start, node.origin.end] : undefined;
}

function texts(document: WikitextParsedSnapshot) {
  return flattenNodes(document.ast).filter((node) => node.type === "text");
}

function roundTrip(snapshot: WikitextParsedSnapshot) {
  return restoreWikitextSnapshot(serializeWikitextSnapshot(snapshot));
}

function insertionPoint(sourceId: string, offset: number) {
  return { sourceId, start: offset, end: offset };
}

describe("semantic source positions", () => {
  it("resolves adjacent lines and arbitrary jumps with the same UTF-16 coordinates", () => {
    const source = "a😀\n\nX\nY\nZ\n";
    const index = createLineIndex(source);
    const forward = Array.from({ length: source.length + 1 }, (_, i) => i);
    for (const offset of [
      ...forward,
      ...Array.from(forward, (_, i) => source.length - i),
      7,
      3,
      8,
      4,
      4,
      2,
      10,
    ]) {
      const prefix = source.slice(0, offset).split("\n");
      expect(index.lineAt(offset)).toBe(prefix.length - 1);
      expect(index.point(offset)).toEqual({
        offset,
        line: prefix.length,
        column: prefix.at(-1)!.length + 1,
      });
    }
  });

  it.each([false, true])(
    "maps protected inline content to its own source after restore (retainSyntax=%s)",
    (retainSyntax) => {
      const source = "软-{}-件-{R|zh-cn:[[Page|名称]]&amp;字;}-";
      const original = parse(source, { retainSyntax, config: ZH_CONFIG });
      const restored = roundTrip(original);
      for (const snapshot of [original, restored]) {
        const nodes = flattenNodes(snapshot.ast).filter(
          (node) => node.type === "text" || node.type === "link",
        );
        expect(nodes.map((node) => getSourceText(snapshot, node))).toEqual([
          "软",
          "件",
          "zh-cn",
          ":",
          "[[Page|名称]]",
          "名称",
          "&amp;字",
          ";",
        ]);
      }
    },
  );

  it.each([false, true])(
    "keeps HTML boundary text and paragraph origins through restore (retainSyntax=%s)",
    (retainSyntax) => {
      const source = "<div>first\r\nsecond\r\nthird\r\nlast</div>";
      const original = parse(source, { retainSyntax });
      const restored = roundTrip(original);
      for (const snapshot of [original, restored]) {
        const container = snapshot.ast.children[0];
        if (container?.type !== "htmlElement") {
          throw new Error("expected an HTML container");
        }
        expect(container.children.map((node) => node.type)).toEqual(["text", "paragraph", "text"]);
        expect(container.children.map((node) => getSourceText(snapshot, node))).toEqual([
          "first",
          "second\nthird",
          "last",
        ]);
      }
    },
  );

  it("keeps empty template parameters and following values at their source offsets", () => {
    const document = parse("{{T||a=|b=x}}");
    const parameters = flattenNodes(document.ast).filter(
      (node) => node.type === "templateParameter",
    );
    expect(parameters.map(spanOf)).toEqual([
      [4, 4],
      [5, 7],
      [8, 11],
    ]);
    expect(parameters.map((node) => getSourceText(document, node))).toEqual(["", "a=", "b=x"]);
    const value = texts(document).find((node) => node.value === "x")!;
    expect(spanOf(value)).toEqual([10, 11]);
    expect(getSourceText(document, value)).toBe("x");
  });
});

describe("source insertion points", () => {
  it.each([false, true])(
    "projects an empty field through CRLF and back after restore (retainSyntax=%s)",
    (retainSyntax) => {
      const source = "😀\r\n{{T||x}}";
      const snapshot = roundTrip(parse(source, { retainSyntax }));
      const field = flattenNodes(snapshot.ast).find((node) => node.type === "templateParameter")!;
      const offset = source.indexOf("|x");
      const input = insertionPoint(findSourceByRole(snapshot.graph, "input")!.id, offset);
      const active = insertionPoint(snapshot.activeSourceId, offset - 1);
      expect(locateRenderedNode(snapshot, field.id)).toEqual({
        coverage: "complete",
        matches: [{ from: active, to: input, precision: "exact" }],
        unmapped: [],
        truncated: false,
      });
      expect(
        mapSourceSpan(snapshot.graph, input, { targetSourceId: active.sourceId }).matches,
      ).toEqual([{ from: input, to: active, precision: "exact" }]);
      expect(findRenderedNodes(snapshot, input).nodes).toContainEqual({
        nodeId: field.id,
        span: input,
        precision: "exact",
      });
      const ids = (start: number, end: number) =>
        findRenderedNodes(snapshot, { sourceId: input.sourceId, start, end }).nodes.map(
          (match) => match.nodeId,
        );
      expect(ids(offset, offset + 1)).toContain(field.id);
      expect(ids(offset - 1, offset)).not.toContain(field.id);
      const value = texts(snapshot).find((node) => node.value === "x")!;
      expect(ids(offset + 1, offset + 1)).toContain(value.id);
      expect(ids(offset + 2, offset + 2)).not.toContain(value.id);
    },
  );

  it.each(["", "😀\r\nX\r\n", "\r\n\rY"])(
    "maps each exact insertion boundary once in %j",
    (source) => {
      const { graph, activeSourceId } = parse(source);
      const sourceId = findSourceByRole(graph, "input")!.id;
      for (let offset = 0; offset <= source.length; offset++) {
        const input = insertionPoint(sourceId, offset);
        const forward = mapSourceSpan(graph, input, { targetSourceId: activeSourceId, limit: 1 });
        if (source[offset - 1] === "\r" && source[offset] === "\n") {
          expect(forward.coverage).toBe("none");
          continue;
        }
        const boundary = source.slice(0, offset).replaceAll("\r\n", "\n").length;
        const normalized = insertionPoint(activeSourceId, boundary);
        expect(forward).toMatchObject({
          matches: [{ to: normalized, precision: "exact" }],
          truncated: false,
        });
        expect(mapSourceSpan(graph, normalized).matches).toEqual([
          { from: normalized, to: input, precision: "exact" },
        ]);
      }
    },
  );

  it("keeps the sole insertion point of an empty page through expansion within the segment budget", async () => {
    const parser = createWikiparser();
    const provider = templateProvider(() => undefined);
    const input = { key: "empty", revision: "v1", text: "" };
    const exact = createWikitextCompiler({ parser, provider, limits: { maxSegments: 2 } });
    const over = createWikitextCompiler({ parser, provider, limits: { maxSegments: 1 } });
    try {
      const { snapshot, inputSourceId } = await exact.compile(input);
      const { graph, activeSourceId } = roundTrip(snapshot);
      const page = insertionPoint(inputSourceId, 0);
      const expanded = insertionPoint(activeSourceId, 0);
      expect(mapSourceSpan(graph, page, { targetSourceId: activeSourceId }).matches).toEqual([
        { from: page, to: expanded, precision: "exact" },
      ]);
      expect(mapSourceSpan(graph, expanded).matches).toEqual([
        { from: expanded, to: page, precision: "exact" },
      ]);
      await expect(over.compile(input)).rejects.toMatchObject({ code: "SOURCE_GRAPH_TOO_LARGE" });
    } finally {
      await Promise.all([exact.dispose(), over.dispose()]);
    }
  });

  it("keeps both original boundaries at a gap in transcluded content", async () => {
    const source = "a<noinclude>x</noinclude>b";
    const {
      snapshot: { graph },
    } = await compileWikitext("{{T}}", { templates: { "Template:T": source } });
    const original = findSourceByRole(graph, "template")!.id;
    const point = insertionPoint(findSourceByRole(graph, "effective")!.id, 1);
    const boundaries = [1, source.indexOf("b")].map((offset) => insertionPoint(original, offset));
    expect(mapSourceSpan(graph, point, { targetSourceId: original }).matches).toEqual(
      boundaries.map((to) => ({ from: point, to, precision: "exact" })),
    );
    for (const from of boundaries) {
      expect(mapSourceSpan(graph, from, { targetSourceId: point.sourceId }).matches).toEqual([
        { from, to: point, precision: "exact" },
      ]);
    }
  });

  it("does not create a copy when a nonempty page expands to nothing", async () => {
    const { snapshot, inputSourceId } = await compileWikitext("{{E}}", {
      templates: { "Template:E": "" },
    });
    const point = insertionPoint(snapshot.activeSourceId, 0);
    expect(mapSourceSpan(snapshot.graph, point).matches).toMatchObject([
      { precision: "enclosing-invocation", to: { sourceId: inputSourceId, start: 0, end: 5 } },
    ]);
    expect(mapSourceSpan(snapshot.graph, point, { includeCoarse: false }).matches).toEqual([]);
  });

  it.each(["", "\n", "<noinclude>hidden</noinclude>"])(
    "only projects the boundary of an empty template when nothing was deleted in %j",
    async (source) => {
      const { snapshot } = await compileWikitext("{{E}}", { templates: { "Template:E": source } });
      const { graph } = roundTrip(snapshot);
      const raw = insertionPoint(findSourceByRole(graph, "template")!.id, 0);
      const body = insertionPoint(findSourceByRole(graph, "effective")!.id, 0);
      for (const [from, to] of [
        [raw, body],
        [body, raw],
      ] as const) {
        expect(mapSourceSpan(graph, from, { targetSourceId: to.sourceId }).matches).toEqual(
          source ? [] : [{ from, to, precision: "exact" }],
        );
      }
    },
  );

  it("locates an empty list item inside generated text at its enclosing invocation", async () => {
    const { snapshot, inputSourceId } = await compileWikitext("{{T}}", {
      templates: { "Template:T": "*\n* B" },
    });
    const item = flattenNodes(snapshot.ast).find((node) => node.type === "listItem")!;
    expect(spanOf(item)).toEqual([1, 1]);
    const span = { sourceId: inputSourceId, start: 0, end: 5 };
    expect(locateRenderedNode(snapshot, item.id)).toMatchObject({
      coverage: "complete",
      matches: [{ to: span, precision: "enclosing-invocation" }],
    });
    expect(locateRenderedNode(snapshot, item.id, { includeCoarse: false }).matches).toEqual([]);
    expect(findRenderedNodes(snapshot, { ...span, start: 1, end: 2 }).nodes).toContainEqual({
      nodeId: item.id,
      span,
      precision: "enclosing-invocation",
    });
    const end = insertionPoint(snapshot.activeSourceId, 5);
    expect(mapSourceSpan(snapshot.graph, end).matches).toEqual([]);
  });

  it("projects insertion points into each repeated argument and preserves empty invocation marks", async () => {
    const source = "😀\r\n{{Twice|ab}}{{Empty}}Z";
    const { snapshot, inputSourceId } = await compileWikitext(source, {
      templates: { "Template:Twice": "{{{1}}}{{{1}}}", "Template:Empty": "" },
    });
    const { graph, activeSourceId } = snapshot;
    expect(snapshot.source).toBe("😀\nababZ");
    const offset = source.indexOf("ab") + 1;
    const point = insertionPoint(inputSourceId, offset);
    const matches = mapSourceSpan(graph, point, { targetSourceId: activeSourceId }).matches;
    expect(matches.map(({ to }) => [to.start, to.end])).toEqual([
      [4, 4],
      [6, 6],
    ]);
    expect(new Set(matches.map((match) => match.occurrenceId)).size).toBe(2);
    for (const { to } of matches) {
      expect(mapSourceSpan(graph, to).matches).toMatchObject([{ to: point, precision: "exact" }]);
    }
    const boundary = insertionPoint(activeSourceId, 7);
    const empty = graph.invocations.find((call) => call.name === "Template:Empty")!;
    expect(mapSourceSpan(graph, boundary).matches).toContainEqual(
      expect.objectContaining({
        invocationId: empty.id,
        precision: "enclosing-invocation",
      }),
    );
    expect(mapSourceSpan(graph, boundary, { includeCoarse: false }).matches).toMatchObject([
      { precision: "exact", to: { start: offset + 1, end: offset + 1 } },
      { precision: "exact", to: { start: source.indexOf("Z"), end: source.indexOf("Z") } },
    ]);
  });
});

describe("semantic source ranges", () => {
  it("distinguishes a list envelope from visible text around a hidden comment and category", () => {
    const source = "* A<!--删-->😀\r\n [[Category:C]]B\r\n** 子";
    const snapshot = parse(source);
    const list = snapshot.ast.children[0]!;
    expect(getSourceText(snapshot, list)).toBe(snapshot.source.slice(2));
    const input = findSourceByRole(snapshot.graph, "input")!;
    const nodes = texts(snapshot);
    expect(nodes.map((node) => getSourceText(snapshot, node))).toEqual(["A", "😀", "B", "子"]);
    for (const node of nodes) {
      const start = source.indexOf(node.value);
      const span = { sourceId: input.id, start, end: start + node.value.length };
      expect(locateRenderedNode(snapshot, node.id)).toMatchObject({
        matches: [{ precision: "exact", to: span }],
      });
      const ids = findRenderedNodes(snapshot, span).nodes.map((item) => item.nodeId);
      expect(ids).toContain(list.id);
      expect(ids).toContain(node.id);
    }
    for (const hidden of ["删", "\r\n ", "Category"]) {
      const start = source.indexOf(hidden);
      const { nodes: located } = findRenderedNodes(snapshot, {
        sourceId: input.id,
        start,
        end: start + hidden.length,
      });
      expect(located.some(({ nodeId }) => nodes.some((node) => node.id === nodeId))).toBe(false);
    }
  });

  it("keeps generated gallery spacing out of the exact source ranges", () => {
    const snapshot = parse("<gallery>\nHelp:Page|说明\n</gallery>");
    const line = flattenNodes(snapshot.ast).find((node) => node.type === "paragraph")!;
    expect(toPlainText(line)).toBe("Help:Page 说明");
    const [link, space, caption] = line.children;
    expect(getSourceText(snapshot, line)).toBe("Help:Page|说明");
    expect(getSourceText(snapshot, link!)).toBe("Help:Page");
    expect(getSourceText(snapshot, caption!)).toBe("说明");
    const located = findRenderedNodes(snapshot, caption!.origin!);
    expect(located.nodes.map(({ nodeId }) => nodeId)).not.toContain(link!.id);
    expect(space!.origin).toBeUndefined();
    expect(locateRenderedNode(snapshot, space!.id)).toMatchObject({
      coverage: "none",
      matches: [],
    });
  });

  it.each([
    ["<b>😀</b>", ["<b>😀</b>", "<b>😀</b>"]],
    ["<div><b>A</b></div>", ["<div><b>A</b></div>", "<b>A</b>"]],
    ["<ul><li>A<li>B</ul>", ["<ul><li>A<li>B</ul>", "<li>A", "<li>B"]],
    ["<b><i>A</b>B</i>", ["<b><i>A</b>B", "<b><i>A</b>", "<i>A", "B"]],
    ["<b>A\n\nB</b>", ["<b>A", "<b>A", "B", "B"]],
    ["<div>tail", ["<div>tail"]],
  ] as const)(
    "covers local HTML content without crossing a reconstructed boundary in %j",
    (source, expected) => {
      const snapshot = parse(source);
      const containers = flattenNodes(snapshot.ast).filter(
        (node) => node.type === "paragraph" || node.type === "htmlElement",
      );
      expect(containers.map((node) => getSourceText(snapshot, node))).toEqual(expected);
    },
  );

  it.each([
    ["<script>secret</script>visible", true],
    ["== <script>secret</script>visible ==", false],
  ] as const)("anchors a blocked HTML placeholder to the offending tag in %j", (source, block) => {
    const snapshot = parse(source, { config: configWithHtmlTags(["script"]) });
    const placeholder = flattenNodes(snapshot.ast).find((node) => node.type === "htmlElement")!;
    expect(placeholder).toMatchObject({ block, blocked: true, children: [] });
    expect(getSourceText(snapshot, placeholder)).toBe("<script>");
    const start = source.indexOf("secret");
    const located = findRenderedNodes(snapshot, {
      sourceId: snapshot.activeSourceId,
      start,
      end: start + 6,
    });
    expect(located.nodes.map((match) => match.nodeId)).not.toContain(placeholder.id);
  });

  it("keeps file caption text on its own range in minimum config", () => {
    const source = "[[File:X.png|alt=Test|link=https://example.com/x|[[A|label]]]]";
    const document = parse(source, { config: MINIMUM_CONFIG });
    const label = texts(document).find((node) => node.value === "label")!;
    expect(spanOf(label)).toEqual([source.indexOf("label"), source.indexOf("label") + 5]);
    expect(getSourceText(document, label)).toBe("label");
  });

  it.each([
    ["==  Head  ==", "Head", 4, 8],
    ["<div> hello</div>", "hello", 6, 11],
    ["''a''", "a", 2, 3],
    ["{|\n| a\n|}", "a", 5, 6],
  ] as const)("keeps visible text at its source offsets in %j", (source, value, start, end) => {
    const document = parse(source);
    const text = texts(document)[0]!;
    expect(text.value).toBe(value);
    expect(spanOf(text)).toEqual([start, end]);
    expect(getSourceText(document, text)).toBe(value);
  });

  it.each([false, true])(
    "keeps multiline list content on its own source ranges (retainSyntax=%s)",
    (retainSyntax) => {
      const source =
        "# A<ref>x\ny</ref>B\n# A<!--x\ny-->B\n# A<includeonly>x\ny</includeonly>B\n# A<nowiki>x\ny</nowiki>B\n# [[Test|a\nb]]\nplain";
      const parsed = parse(source, { retainSyntax });
      const snapshot = roundTrip(parsed);
      const [list, paragraph] = snapshot.ast.children;
      if (list?.type !== "list" || !paragraph) throw new Error("expected a list followed by text");
      expect(list.ordered).toBe(true);
      expect(list.children.map((item) => getSourceText(snapshot, item))).toEqual([
        "A<ref>x\ny</ref>B",
        "A<!--x\ny-->B",
        "A<includeonly>x\ny</includeonly>B",
        "A<nowiki>x\ny</nowiki>B",
        "[[Test|a\nb]]",
      ]);
      expect(
        list.children.map(
          (item) =>
            item.type === "listItem" &&
            item.children.map((child) => [child.type, getSourceText(snapshot, child)]),
        ),
      ).toEqual([
        [
          ["text", "A"],
          ["reference", "<ref>x\ny</ref>"],
          ["text", "B"],
        ],
        [
          ["text", "A"],
          ["comment", "<!--x\ny-->"],
          ["text", "B"],
        ],
        [
          ["text", "A"],
          ["text", "B"],
        ],
        [
          ["text", "A"],
          ["extension", "<nowiki>x\ny</nowiki>"],
          ["text", "B"],
        ],
        [["link", "[[Test|a\nb]]"]],
      ]);
      expect(getSourceText(snapshot, paragraph)).toBe("plain");
    },
  );

  it("keeps hidden prefixes once and maps definition text back to its source", () => {
    const snapshot = parse(
      "# A\n__NOTOC__# B\n<!--u\nv--># C\n<references/>; [[A:B|label]]: D\nnext",
    );
    const nodes = flattenNodes(snapshot.ast);
    expect(
      nodes
        .filter((node) => ["behaviorSwitch", "comment", "extension"].includes(node.type))
        .map((node) => getSourceText(snapshot, node)),
    ).toEqual(["__NOTOC__", "<!--u\nv-->", "<references/>"]);
    expect(
      nodes.filter((node) => node.type === "text").map((node) => getSourceText(snapshot, node)),
    ).toEqual(["A", "B", "C", "label", "D", "next"]);
  });

  it.each([
    [
      "* a\nb",
      [
        ["a", 2, 3],
        ["b", 4, 5],
      ],
    ],
    [
      "[[A]] tail",
      [
        ["A", 2, 3],
        [" tail", 5, 10],
      ],
    ],
  ] as const)("separates the two text ranges in %j", (source, expected) => {
    const document = parse(source);
    const nodes = texts(document);
    expect(nodes.map((node) => [node.value, node.origin?.start, node.origin?.end])).toEqual(
      expected,
    );
    expect(nodes.map((node) => getSourceText(document, node))).toEqual(
      expected.map(([value]) => value),
    );
  });

  it("keeps the entire indented table and its caption blocks within their own ranges", () => {
    const table = "{|\n|+ class=cap | A\n* B\nC\n| x\n\n\n|}";
    const parsed = parse(`:: ${table}\nnext`, { retainSyntax: false });
    const restored = roundTrip(parsed);
    const nodes = flattenNodes(restored.ast);
    expect(
      nodes
        .filter((node) => node.type === "definitionDescription" || node.type === "table")
        .map((node) => getSourceText(restored, node)),
    ).toEqual([table, table, table]);
    const caption = nodes.find((node) => node.type === "tableCaption")!;
    expect(getSourceText(restored, caption)).toBe("\n|+ class=cap | A\n* B\nC");
    expect(caption.children.map((node) => [node.type, getSourceText(restored, node)])).toEqual([
      ["text", "A"],
      ["list", "B"],
      ["text", "C"],
    ]);
    const cell = nodes.find((node) => node.type === "tableCell")!;
    expect(getSourceText(restored, cell)).toBe("\n| x\n\n");
    expect(cell.children.map((node) => node.type)).toEqual(["text", "paragraph"]);
    expect(getSourceText(restored, restored.ast.children.at(-1)!)).toBe("next");
  });
});
