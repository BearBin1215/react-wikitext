import { isDeepStrictEqual } from "node:util";
import { createTemplateTableProvider, createWikitextCompiler } from "react-wikitext/expand";
import type { WikitextParser } from "react-wikitext/parse";
import { mapSourceSpan, type WikitextSourceGraph } from "react-wikitext/query";
import { measureHeap } from "./heap";

export const repeatedArgument = {
  name: "repeated-argument",
  text: "{{T|" + "A".repeat(32) + "}}",
  template: "{{{1}}}".repeat(768),
};

const cases = [
  { name: "dense-deletions", text: "{{T}}", template: "x<noinclude>q</noinclude>".repeat(3600) },
  repeatedArgument,
  {
    name: "long-urlencode",
    text: "{{T|" + "中🌳".repeat(1800) + "}}",
    template: "{{urlencode:{{{1}}}}}",
  },
];

/** 保留编译器和两次编译的结果。热编译仍要执行求值、拼接来源图和解析最终正文。 */
async function measureCase(
  parser: WikitextParser,
  { name, text, template }: (typeof cases)[number],
) {
  const compiler = createWikitextCompiler({
    parser,
    provider: createTemplateTableProvider({
      key: name,
      revision: "v1",
      templates: { "Template:T": template },
    }),
  });
  try {
    const input = { key: name, revision: "v1", text };
    const compile = () => compiler.compile(input, { failureMode: "throw" });
    const first = await measureHeap(compile);
    const cached = await measureHeap(compile);
    if (
      first.value.stats.programCompilations !== 1 ||
      !isDeepStrictEqual(first.value.snapshot, cached.value.snapshot)
    )
      throw new Error("Inconsistent compilation in " + name);

    const { graph, activeSourceId, source } = cached.value.snapshot;
    const role = name === "dense-deletions" ? "template" : "input";
    const sourceId = graph.sources.find((s) => s.role === role)!.id;
    const start = role === "template" ? 0 : text.indexOf("|") + 1;
    const span = { sourceId, start, end: start + 1 };
    const options = { targetSourceId: activeSourceId, limit: 1024 };
    const query = (target: WikitextSourceGraph) => mapSourceSpan(target, span, options);
    // 用另一个图对象预热代码。索引按图身份缓存，测量时保留第一次的结果和已建索引。
    query({ ...graph });
    const initial = await measureHeap(() => query(graph));
    const repeat = await measureHeap(() => query(graph));
    const { matches, truncated, coverage } = initial.value;
    if (truncated || coverage !== "complete" || !isDeepStrictEqual(initial.value, repeat.value))
      throw new Error("Inconsistent source mapping in " + name);
    return {
      name,
      inputChars: text.length,
      templateChars: template.length,
      outputChars: source.length,
      segments: graph.segments.length,
      deletions: graph.segments.filter((s) => s.kind === "delete").length,
      matches: matches.length,
      exactMatches: matches.filter((m) => m.precision === "exact").length,
      programCacheHits: cached.value.stats.programCacheHits,
      providerRequests: cached.value.stats.providerRequests,
      heap: {
        compile: first.heap,
        cachedCompile: cached.heap,
        firstQuery: initial.heap,
        cachedQuery: repeat.heap,
      },
    };
  } finally {
    await compiler.dispose();
  }
}

export async function measureGraphCosts(parser: WikitextParser) {
  const rows = [];
  for (const input of cases) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- 每次只能观测一个工作负载的堆。
    rows.push(await measureCase(parser, input));
  }
  return rows;
}

export function graphCostSummary(rows: Awaited<ReturnType<typeof measureGraphCosts>>) {
  const lines = [
    "",
    "## Source graph heap observations",
    "",
    "Each fixture runs twice on one compiler, then calls mapSourceSpan twice on the second graph. A compiler cache hit reuses programs and still builds a new snapshot. A query cache hit reuses indexes and still creates matches. Each pair keeps both results reachable through the second GC reading.",
    "",
    "The query maps one UTF-16 code unit into the expanded text, with a limit of 1,024 matches. It selects the first surviving template character for dense deletions and the first argument character for the other cases. Repetition produces 768 exact copies. URL encoding preserves only the enclosing invocation.",
    "",
    "| Fixture | Input / template / output chars | Segments / deleted | Exact / total matches | Stage | GCs | Observed peak growth (B) | Estimated allocation (B) | Post-GC change (B) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    for (const [stage, heap] of Object.entries(row.heap)) {
      lines.push(
        `| ${row.name} | ${row.inputChars} / ${row.templateChars} / ${row.outputChars} | ${row.segments} / ${row.deletions} | ${row.exactMatches} / ${row.matches} | ${stage} | ${heap.collections} | ${heap.peak - heap.start} | ${heap.allocatedEstimate} | ${heap.afterGc - heap.start} |`,
      );
    }
  }
  return lines;
}
