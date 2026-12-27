import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { flattenNodes, type WikitextParsedSnapshot } from "react-wikitext/ast";
import { createTemplateTableProvider } from "react-wikitext/expand";
import type { WikitextStageName, WikitextStageSink } from "@/core/instrumentation";
import {
  prepareWikitext,
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";
import { createWikiparser, type WikitextParser } from "react-wikitext/parse";
import { WikitextView } from "react-wikitext/view";
import { compileWikitext } from "../helpers/expand";
import { buildFixture } from "../helpers/fixtures";
import { MINIMUM_CONFIG, ZH_CONFIG } from "../helpers/configs";
import { costSummary, measureCosts, switchCostInputs } from "./costs";
import { deepInputCases, measureDeepInput } from "./deep-inputs";
import { graphCostSummary, measureGraphCosts, repeatedArgument } from "./graph-costs";

const OUTPUT_DIR = resolve("test-results/bench");
const REPORT_PATH = resolve(OUTPUT_DIR, "report.json");
const SUMMARY_PATH = resolve(OUTPUT_DIR, "summary.md");
const WARMUP = 2;
const SAMPLES = 10;

const parser = createWikiparser({ config: ZH_CONFIG });

interface StageResult {
  readonly samples: readonly number[];
  readonly median: number;
  readonly p25: number;
  readonly p75: number;
}

function quantile(sorted: readonly number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
}

function summarize(samples: readonly number[]): StageResult {
  // oxlint-disable-next-line unicorn/no-array-sort -- ES2022 target has no toSorted
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    samples,
    median: quantile(sorted, 0.5),
    p25: quantile(sorted, 0.25),
    p75: quantile(sorted, 0.75),
  };
}

/** 预热时不传样本编号，避免将预热阶段的耗时计入结果。 */
async function measure(run: (sample?: number) => unknown): Promise<StageResult> {
  for (let index = 0; index < WARMUP; index++) {
    await run();
  }
  const samples: number[] = [];
  for (let index = 0; index < SAMPLES; index++) {
    const started = performance.now();
    await run(index);
    samples.push(performance.now() - started);
  }
  return summarize(samples);
}

/** 同一阶段可能执行多次，按样本编号累加，未执行的阶段保留 0。 */
async function measureProfiled(run: (sink?: WikitextStageSink) => unknown) {
  const phaseSamples = new Map<WikitextStageName, number[]>();
  const total = await measure((index) => {
    if (index === undefined) return run();
    return run((stage, durationMs) => {
      let samples = phaseSamples.get(stage);
      if (!samples) {
        samples = Array<number>(SAMPLES).fill(0);
        phaseSamples.set(stage, samples);
      }
      samples[index] = samples[index]! + durationMs;
    });
  });
  const phases: Record<string, StageResult> = {};
  for (const [stage, samples] of phaseSamples) {
    phases[stage] = summarize(samples);
  }
  return { total, phases };
}

function topLevelCalls({ graph }: WikitextParsedSnapshot): number {
  return graph.invocations.filter((call) => call.parentId === undefined).length;
}

function countTreeNodes(node: unknown): number {
  const candidate = node as { children?: readonly unknown[] };
  return (
    1 +
    (candidate.children ?? []).reduce<number>((total, child) => total + countTreeNodes(child), 0)
  );
}

/** 编译从原始文本开始，语义构建复用固定的语法程序。节点统计在计时外完成。 */
async function measureParserStages(instance: WikitextParser, source: string, pageName: string) {
  const options = { pageName };
  const program = instance.compile(source, options);
  return {
    nodeCounts: {
      syntax: countTreeNodes(program.syntax),
      semantic: flattenNodes(instance.build(program)).length,
    },
    stages: {
      compile: await measure(() => instance.compile(source, options)),
      build: await measure(() => instance.build(program)),
    },
  };
}

function git(args: readonly string[]): string | null {
  try {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

interface FixtureReport {
  readonly name: string;
  readonly kind: string;
  readonly degraded: boolean;
  readonly sourceChars: number;
  readonly sourceSummary: string;
  readonly nodeCounts: Record<string, number>;
  readonly stages: Record<string, StageResult>;
}

async function main(): Promise<void> {
  mkdirSync(OUTPUT_DIR, { recursive: true });

  const articleSource = buildFixture(20_000);
  const denseSource = Array.from({ length: 2_400 }, (_, index) => `* item ${index}`).join("\n\n");
  const tableSource = [
    "== Tables ==",
    ...Array.from({ length: 40 }, (_, index) =>
      [
        '{| class="wikitable"',
        "|+ Caption",
        "! A !! B",
        "|-",
        `| value ${index} || [[Link ${index}|label]]`,
        "|}",
        `<ref name="r${index}">note ${index}</ref>`,
      ].join("\n"),
    ),
  ].join("\n\n");

  const fixtures: FixtureReport[] = [];

  const article = parser.parse(articleSource, { pageName: "Bench article" });
  const articlePrepared = prepareWikitext(article);
  const articlePrepare = await measureProfiled((profile) => {
    const prepared = prepareWikitext(article, { profile });
    if (prepared.hast.children.length === 0) {
      throw new Error("empty prepared document");
    }
  });
  const serializedArticle = serializeWikitextRenderSnapshot(articlePrepared);
  const articleStages = await measureParserStages(parser, articleSource, "Bench article");
  fixtures.push({
    name: "article-20k",
    kind: "regular",
    degraded: false,
    sourceChars: articleSource.length,
    sourceSummary: "headings, links, lists, tables, templates, refs and HTML blocks",
    nodeCounts: {
      ...articleStages.nodeCounts,
      hast: countTreeNodes(articlePrepared.hast),
    },
    stages: {
      parse: await measure(() => parser.parse(articleSource, { pageName: "Bench article" })),
      ...articleStages.stages,
      prepare: articlePrepare.total,
      ...articlePrepare.phases,
      serialize: await measure(() => serializeWikitextRenderSnapshot(articlePrepared)),
      restore: await measure(() => {
        const restored = restoreWikitextRenderSnapshot(serializedArticle);
        if (restored.hast.children.length === 0) {
          throw new Error("empty restored document");
        }
      }),
      render: await measure(() => {
        const html = renderToStaticMarkup(
          createElement(WikitextView, { snapshot: articlePrepared }),
        );
        if (html.length === 0) {
          throw new Error("empty HTML");
        }
      }),
    },
  });

  const denseStages = await measureParserStages(parser, denseSource, "Bench lists");
  fixtures.push({
    name: "dense-lists",
    kind: "dense-list",
    degraded: false,
    sourceChars: denseSource.length,
    sourceSummary: "2400 independent list items",
    nodeCounts: denseStages.nodeCounts,
    stages: {
      parse: await measure(() => parser.parse(denseSource, { pageName: "Bench lists" })),
      ...denseStages.stages,
    },
  });

  const files = Array.from(
    { length: 600 },
    (_, index) => "[[File:X.png|1px|alt=Test|link=https://example.com/" + index + "]]",
  ).join(" ");
  for (const fixture of [
    {
      name: "dense-categories",
      source: "a" + "\n<!-- c --> [[Category:X]]".repeat(2_400) + "\nb",
      summary: "2400 categories interleaved with whitespace and comments",
      pageName: "Bench categories",
      config: ZH_CONFIG,
    },
    {
      name: "syntax-wide-links",
      source: Array.from({ length: 2_400 }, (_, index) => `[[Item ${index}|label]]`).join(" "),
      summary: "2400 sibling links with repeated labels",
      config: ZH_CONFIG,
    },
    {
      name: "syntax-empty-parameters",
      source: `{{T${"|".repeat(2_400)}}}`,
      summary: "one template with 2400 empty parameters",
      config: ZH_CONFIG,
    },
    {
      name: "syntax-file-parameters",
      source: files,
      summary: "600 files with size, alt and external link parameters (minimum config)",
      config: MINIMUM_CONFIG,
    },
    {
      name: "syntax-file-aliases",
      source: files,
      summary: "600 files with configured size, alt and external link parameters",
      config: ZH_CONFIG,
    },
  ]) {
    const instance = createWikiparser({ config: fixture.config });
    fixtures.push({
      name: fixture.name,
      kind: "syntax",
      degraded: false,
      sourceChars: fixture.source.length,
      sourceSummary: fixture.summary,
      ...(await measureParserStages(instance, fixture.source, fixture.pageName ?? "Bench syntax")),
    });
  }

  const tableDocument = parser.parse(tableSource, { pageName: "Bench tables" });
  const tablePrepared = prepareWikitext(tableDocument);
  fixtures.push({
    name: "tables-references",
    kind: "prepare",
    degraded: false,
    sourceChars: tableSource.length,
    sourceSummary: "40 tables with captions plus references",
    nodeCounts: {
      semantic: flattenNodes(tableDocument.ast).length,
      hast: countTreeNodes(tablePrepared.hast),
    },
    stages: {
      prepare: await measure(() => {
        const prepared = prepareWikitext(tableDocument);
        if (prepared.headings.length === 0) {
          throw new Error("fixture lost its headings");
        }
      }),
    },
  });

  const largeTable = Object.fromEntries(
    Array.from({ length: 1_000 }, (_, index) => [`Template:T${index}`, `body ${index} {{{1|}}}`]),
  );
  fixtures.push({
    name: "provider-table-1k",
    kind: "expand",
    degraded: false,
    sourceChars: largeTable["Template:T0"]!.length,
    sourceSummary: "1000-entry template table copied per construction",
    nodeCounts: { templates: 1_000 },
    stages: {
      copy: await measure(() =>
        createTemplateTableProvider({ key: "bench", revision: "v1", templates: largeTable }),
      ),
    },
  });

  const repeated = {
    name: "expand-repeated",
    source: `${"{{Nested}}".repeat(100)}\n${"{{List|x|y}}".repeat(100)}`,
    templates: {
      "Template:Left": "| {{{1}}} || {{{2}}}\n|-\n",
      "Template:Right": "| {{{1}}} || {{{2}}}\n|-\n",
      "Template:Nested": "{{Left|a|{{Right|b|c}}}}",
      "Template:List": "* {{{1}}}\n* {{{2}}}\n",
    },
  };
  const runRepeated = (profile?: WikitextStageSink) =>
    compileWikitext(repeated.source, { parser, templates: repeated.templates, profile });
  const expandRepeated = await measureProfiled(runRepeated);
  const repeatedResult = await runRepeated();
  expect(repeatedResult.status).toBe("complete");
  fixtures.push({
    name: repeated.name,
    kind: "expand",
    degraded: false,
    sourceChars: repeated.source.length,
    sourceSummary: "100 repeated nested template calls plus 100 list calls",
    nodeCounts: {
      records: topLevelCalls(repeatedResult.snapshot),
      expandedChars: repeatedResult.snapshot.source.length,
    },
    stages: {
      expand: expandRepeated.total,
      ...Object.fromEntries(
        Object.entries(expandRepeated.phases).map(([stage, result]) => [`expand:${stage}`, result]),
      ),
    },
  });

  const nested = {
    name: "expand-nested",
    source: "{{D0}}",
    templates: Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `Template:D${index}`,
        index === 11 ? "end" : `{{D${index + 1}}}`,
      ]),
    ),
  };
  const runNested = () => compileWikitext(nested.source, { parser, templates: nested.templates });
  const expandNested = await runNested();
  expect(expandNested.snapshot.source).toBe("end");
  fixtures.push({
    name: nested.name,
    kind: "expand",
    degraded: false,
    sourceChars: nested.source.length,
    sourceSummary: "12-level nested template calls",
    nodeCounts: { records: topLevelCalls(expandNested.snapshot) },
    stages: { expand: await measure(runNested) },
  });

  async function measurePartial(name: string, source: string, sourceSummary: string) {
    const run = async () => {
      const result = await compileWikitext(source, { parser });
      if (result.status !== "partial") throw new Error(name + " expected partial expansion");
      return result;
    };
    const { snapshot } = await run();
    fixtures.push({
      name,
      kind: "expand",
      degraded: true,
      sourceChars: source.length,
      sourceSummary,
      nodeCounts: {
        records: topLevelCalls(snapshot),
        diagnostics: snapshot.diagnostics.length,
      },
      stages: { expand: await measure(run) },
    });
  }
  await measurePartial(
    "expand-degraded",
    "{{Missing}} and {{#if:a|b}}",
    "missing template and conditional",
  );

  // 规模统计覆盖整个矩阵，重复计时各选一组中等深度输入。
  const deepInputs = [];
  for (const input of deepInputCases) {
    const size = measureDeepInput(parser, input);
    deepInputs.push(size);
    if (input.timed) {
      fixtures.push({
        name: input.name,
        kind: "deep-input",
        degraded: false,
        sourceChars: size.sourceChars,
        sourceSummary: `${size.depth} nested templates with ${size.innerChars} inner characters`,
        nodeCounts: { syntax: size.syntaxNodes, semantic: size.semanticNodes },
        stages: {
          compile: await measure(() => parser.compile(input.source)),
          parse: await measure(() => parser.parse(input.source)),
          retainSyntax: await measure(() => parser.parse(input.source, { retainSyntax: true })),
        },
      });
      await measurePartial("expand-" + input.name, input.source, "default limits, no templates");
    }
  }

  const graphCosts = await measureGraphCosts(parser);
  const costs = await measureCosts(parser, [
    ...deepInputCases,
    {
      name: "article-20k",
      source: articleSource,
      templates: {
        "Template:Infobox": "{{{name}}} {{{value}}}",
        "Template:Nested": "{{{x}}}",
      },
    },
    nested,
    repeated,
    ...switchCostInputs(80),
    {
      name: "expand-" + repeatedArgument.name,
      source: repeatedArgument.text,
      templates: { "Template:T": repeatedArgument.template },
    },
    {
      name: "expand-dynamic",
      source: "{{A{{Suffix}}|{{B}}}}",
      templates: {
        "Template:Suffix": "name",
        "Template:Aname": "{{{1}}}{{{1}}}",
        "Template:B": "b",
      },
    },
  ]);
  const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
    name: string;
    version: string;
  };

  const processors = cpus();
  const report = {
    schemaVersion: 3,
    generatedAt: new Date().toISOString(),
    package: { name: packageJson.name, version: packageJson.version },
    git: {
      commit: git(["rev-parse", "HEAD"]),
      dirty: (git(["status", "--porcelain"]) ?? "") !== "",
    },
    environment: {
      node: process.version,
      platform: platform(),
      release: release(),
      arch: arch(),
      cpu: processors[0]?.model ?? "unknown",
      cpus: processors.length,
      totalMemoryMb: Math.round(totalmem() / 1024 / 1024),
    },
    parser: { name: parser.name, version: parser.version },
    sampling: { warmup: WARMUP, samples: SAMPLES, unit: "ms" },
    fixtures,
    deepInputs,
    costs,
    graphCosts,
  };

  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  const lines = [
    "# Benchmark summary",
    "",
    `Generated: ${report.generatedAt}`,
    `Node: ${report.environment.node}; parser: ${report.parser.name}@${report.parser.version}`,
    `Commit: ${report.git.commit ?? "unknown"}${report.git.dirty ? " (dirty)" : ""}`,
    "",
    "The `compile` stage starts from source text. The `build` stage reuses a compiled syntax program. The `parse` stage measures the complete snapshot, including its source graph.",
    "",
    "| Fixture | Syntax nodes | Semantic nodes | Stage | Samples | Median (ms) | IQR (ms) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const fixture of fixtures) {
    for (const [stage, result] of Object.entries(fixture.stages)) {
      lines.push(
        `| ${fixture.name}${fixture.degraded ? " (degraded)" : ""} | ${fixture.nodeCounts.syntax ?? "—"} | ${fixture.nodeCounts.semantic ?? "—"} | ${stage} | ${result.samples.length} | ${result.median.toFixed(2)} | ${result.p25.toFixed(2)}–${result.p75.toFixed(2)} |`,
      );
    }
  }
  lines.push(
    "",
    "## Deep input sizes",
    "",
    "The parameters series nests calls in a parameter. The name series nests calls in the template name. Compare rows at fixed depth or fixed inner length.",
    "",
    "Each row counts UTF-16 code units once outside timing. JSON sizes are uncompressed UTF-8 bytes. These measurements do not estimate heap usage.",
    "",
    "### Compiled syntax tree",
    "",
    "The nameParts columns count stored literal characters and source ranges separately. Referenced source text contributes no additional literal characters.",
    "",
    "| Fixture | Depth | Inner chars | Source chars | Nodes | ID chars | Template props.name chars | nameParts literal chars | nameParts ranges | Syntax JSON bytes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const row of deepInputs) {
    lines.push(
      `| ${row.name} | ${row.depth} | ${row.innerChars} | ${row.sourceChars} | ${row.syntaxNodes} | ${row.syntaxIdChars} | ${row.syntaxTemplateNameChars} | ${row.syntaxNamePartChars} | ${row.syntaxNamePartRanges} | ${row.syntaxJsonBytes} |`,
    );
  }
  lines.push(
    "",
    "### Parsed snapshot without retained syntax",
    "",
    "| Fixture | Source chars | Semantic nodes | ID chars | origin.syntaxId chars | Template name chars | Template displayName chars | Snapshot JSON bytes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const row of deepInputs) {
    lines.push(
      `| ${row.name} | ${row.sourceChars} | ${row.semanticNodes} | ${row.semanticIdChars} | ${row.originSyntaxIdChars} | ${row.semanticTemplateNameChars} | ${row.displayNameChars} | ${row.parsedJsonBytes} |`,
    );
  }
  lines.push(...costSummary(costs), ...graphCostSummary(graphCosts));
  writeFileSync(SUMMARY_PATH, `${lines.join("\n")}\n`);
  console.log(`Benchmark report written to ${REPORT_PATH}`);
}

it("measures compile, build, parse, prepare, render and expand and writes a report", main);
