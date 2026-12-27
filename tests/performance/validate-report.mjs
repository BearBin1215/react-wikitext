import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const REPORT = resolve("test-results/bench/report.json");
const SUMMARY = resolve("test-results/bench/summary.md");

function fail(message) {
  console.error(`Invalid benchmark report: ${message}`);
  process.exit(1);
}

function checkCounts(record, keys, label, minimum = 0) {
  for (const key of keys) {
    if (!Number.isSafeInteger(record?.[key]) || record[key] < minimum)
      fail(`invalid ${label}.${key}`);
  }
}

function checkHeap(heap, label) {
  checkCounts(heap, ["start", "end", "peak", "afterGc"], label, 1);
  checkCounts(heap, ["collections", "reclaimed", "allocatedEstimate"], label);
  const boundaryPeak = Math.max(heap.start, heap.end);
  if (heap.peak < boundaryPeak) fail("invalid peak in " + label);
  if (!heap.collections && (heap.peak !== boundaryPeak || heap.reclaimed))
    fail("inconsistent heap readings without GC in " + label);
  if (heap.allocatedEstimate !== Math.max(0, heap.end - heap.start + heap.reclaimed))
    fail("inconsistent allocation estimate in " + label);
}

let report;
try {
  report = JSON.parse(readFileSync(REPORT, "utf8"));
} catch (error) {
  fail(`cannot read ${REPORT}: ${error instanceof Error ? error.message : String(error)}`);
}

if (report.schemaVersion !== 3) {
  fail(`unexpected schemaVersion ${report.schemaVersion}`);
}
for (const section of ["package", "git", "environment", "parser", "sampling", "fixtures"]) {
  if (!report[section] || typeof report[section] !== "object") {
    fail(`missing ${section}`);
  }
}
if (report.sampling.warmup < 2 || report.sampling.samples < 10) {
  fail("warmup or sample count below the documented minimum");
}
if (!report.environment.node || !report.parser.name || !report.parser.version) {
  fail("missing environment or parser identity");
}
if (!report.git.commit) {
  fail("missing commit identity");
}

const syntaxStages = ["compile", "build"];
const deepStages = ["compile", "parse", "retainSyntax"];
const required = {
  "article-20k": [
    "parse",
    ...syntaxStages,
    "prepare",
    "prepare-clone",
    "prepare-plugin",
    "prepare-convert",
    "prepare-rehype",
    "prepare-assemble",
    "serialize",
    "restore",
    "render",
  ],
  "dense-lists": ["parse", ...syntaxStages],
  "dense-categories": syntaxStages,
  "syntax-wide-links": syntaxStages,
  "syntax-empty-parameters": syntaxStages,
  "syntax-file-aliases": syntaxStages,
  "syntax-file-parameters": syntaxStages,
  "deep-parameters-150": deepStages,
  "deep-name-200-10000": deepStages,
  "expand-deep-parameters-150": ["expand"],
  "expand-deep-name-200-10000": ["expand"],
  "tables-references": ["prepare"],
  "provider-table-1k": ["copy"],
  "expand-repeated": [
    "expand",
    "expand:normalize",
    "expand:page-syntax",
    "expand:template",
    "expand:evaluate",
    "expand:fetch",
    "expand:assemble",
    "expand:final-syntax",
    "expand:build",
  ],
  "expand-nested": ["expand"],
  "expand-degraded": ["expand"],
};
const byName = new Map();
for (const fixture of report.fixtures) {
  const { name, degraded } = fixture;
  if (degraded !== (name === "expand-degraded" || name.startsWith("expand-deep-")))
    fail("incorrect degradation flag for " + name);
  byName.set(name, fixture);
}
for (const [name, stages] of Object.entries(required)) {
  const fixture = byName.get(name);
  if (!fixture) {
    fail(`missing fixture ${name}`);
  }
  for (const stage of stages) {
    const result = fixture.stages?.[stage];
    if (!result) {
      fail(`missing stage ${name}.${stage}`);
    }
    if (!Array.isArray(result.samples) || result.samples.length !== report.sampling.samples) {
      fail(`stage ${name}.${stage} does not contain ${report.sampling.samples} samples`);
    }
    for (const sample of result.samples) {
      if (!Number.isFinite(sample) || sample < 0) {
        fail(`stage ${name}.${stage} contains an invalid sample`);
      }
    }
    for (const key of ["median", "p25", "p75"]) {
      if (!Number.isFinite(result[key]) || result[key] < 0) {
        fail(`stage ${name}.${stage} has an invalid ${key}`);
      }
    }
  }
  if (!fixture.nodeCounts || Object.keys(fixture.nodeCounts).length === 0) {
    fail(`fixture ${name} has no node counts`);
  }
  if (stages.includes("compile") && !(fixture.nodeCounts.syntax > 0)) {
    fail(`fixture ${name} has no syntax node count`);
  }
  if (stages.includes("build") && !(fixture.nodeCounts.semantic > 0)) {
    fail(`fixture ${name} has no semantic node count`);
  }
}

if (!Array.isArray(report.deepInputs)) {
  fail("missing deep input sizes");
}
const sizes = new Map(report.deepInputs.map((row) => [row.name, row]));
for (const [depth, innerChars] of [
  [75, 1],
  [150, 1],
  [300, 1],
  [100, 10_000],
  [200, 10_000],
  [400, 10_000],
  [400, 5_000],
  [400, 2_500],
]) {
  const parameters = innerChars === 1;
  const name = parameters ? `deep-parameters-${depth}` : `deep-name-${depth}-${innerChars}`;
  const row = sizes.get(name);
  const sourceChars = depth * (parameters ? 6 : 7) + innerChars;
  if (row?.depth !== depth || row.innerChars !== innerChars || row.sourceChars !== sourceChars) {
    fail(`missing or inconsistent input sizes for ${name}`);
  }
  // 动态名称组只有最内层是静态名称，其余各层恰好引用一次内层调用。
  if (
    row.syntaxNamePartRanges !== (parameters ? 0 : depth - 1) ||
    !Number.isSafeInteger(row.syntaxNamePartChars) ||
    (parameters ? row.syntaxNamePartChars !== 0 : row.syntaxNamePartChars <= 0)
  ) {
    fail(`invalid nameParts sizes for ${name}`);
  }
  checkCounts(
    row,
    [
      "syntaxNodes",
      "syntaxIdChars",
      "syntaxTemplateNameChars",
      "syntaxJsonBytes",
      "semanticNodes",
      "semanticIdChars",
      "originSyntaxIdChars",
      "semanticTemplateNameChars",
      "displayNameChars",
      "parsedJsonBytes",
    ],
    "size " + name,
    1,
  );
}

if (!Array.isArray(report.graphCosts)) fail("missing source graph observations");
const graphRows = new Map(report.graphCosts.map((row) => [row.name, row]));
if (graphRows.size !== report.graphCosts.length) fail("duplicate source graph observations");
for (const [name, expected] of Object.entries({
  "dense-deletions": { outputChars: 3600, deletions: 3600, matches: 1, exactMatches: 1 },
  "repeated-argument": { outputChars: 768 * 32, deletions: 0, matches: 768, exactMatches: 768 },
  "long-urlencode": { outputChars: 1800 * 21, deletions: 0, matches: 1, exactMatches: 0 },
})) {
  const row = graphRows.get(name);
  checkCounts(row, ["inputChars", "templateChars", "segments"], name, 1);
  if (row.programCacheHits !== 1 || row.providerRequests !== 0)
    fail("missing compiler cache hit in " + name);
  for (const [key, value] of Object.entries(expected)) {
    if (row[key] !== value) fail("unexpected " + key + " in " + name);
  }
  for (const stage of ["compile", "cachedCompile", "firstQuery", "cachedQuery"]) {
    checkHeap(row.heap?.[stage], name + "/" + stage);
  }
}

if (!Array.isArray(report.costs)) fail("missing cost observations");
const costRows = new Map(report.costs.map((row) => [row.name + "/" + row.mode, row]));
if (costRows.size !== report.costs.length) fail("duplicate cost observations");
// 分批获取不应重做已提交的前缀。每个 switch 的独立后缀至多额外探测一遍。
const switchKeys = 80;
const workLimits = {
  "expand-nested": { batches: 12, finalCalls: 12, maxEvaluated: 12 },
  // 100 组相同调用，每组共 10 条记录，每批允许额外探测一组。
  "expand-repeated": { batches: 3, finalCalls: 1_000, maxEvaluated: 1_000 + 3 * 10 },
  "expand-repeated-argument": { batches: 1, finalCalls: 769, maxEvaluated: 769 },
  "expand-dynamic": { batches: 3, finalCalls: 5, maxEvaluated: 6 },
  "expand-switch-page": {
    batches: switchKeys,
    finalCalls: 2 * switchKeys + 1,
    maxEvaluated: 3 * switchKeys + 1,
  },
  "expand-switch-pair": {
    batches: switchKeys,
    finalCalls: 2 * switchKeys + 2,
    maxEvaluated: 2 * switchKeys + 4,
  },
  "expand-switch-template": {
    batches: switchKeys + 1,
    finalCalls: 2 * switchKeys + 2,
    maxEvaluated: 3 * switchKeys + 2,
  },
};
for (const name of [...sizes.keys(), "article-20k", ...Object.keys(workLimits)]) {
  const deep = sizes.get(name);
  for (const mode of ["compile", "parse", "retainSyntax", "expand"]) {
    const label = name + "/" + mode;
    const row = costRows.get(label);
    checkCounts(row, ["scans", "ranges", "markers", "separators", "pairLookups"], label, 1);
    checkCounts(row, ["positions", "callScans", "callRanges"], label);
    const { heap, expansion } = row;
    checkHeap(heap, label);
    checkCounts(heap, ["jsonBytes"], label, 1);
    if (mode !== "expand") {
      if (expansion || row.scans !== 1 || row.callScans || row.callRanges)
        fail("unexpected extra work in " + label);
      const nodes = deep?.syntaxNodes ?? byName.get(name)?.nodeCounts.syntax;
      if (mode === "parse" ? row.positions !== 0 : nodes && row.positions !== nodes)
        fail("unexpected position count in " + label);
      if (deep && mode === "compile" && heap.jsonBytes !== deep.syntaxJsonBytes)
        fail("mismatched syntax size in " + label);
      if (deep && mode === "parse" && heap.jsonBytes !== deep.parsedJsonBytes)
        fail("mismatched snapshot size in " + label);
      if (deep && mode === "retainSyntax" && heap.jsonBytes <= deep.parsedJsonBytes)
        fail("missing retained syntax in " + label);
      continue;
    }
    if (expansion?.status !== (deep ? "partial" : "complete"))
      fail("unexpected expansion status in " + label);
    checkCounts(expansion, ["batches"], label);
    checkCounts(
      expansion,
      [
        "buffers",
        "rounds",
        "evaluatedCalls",
        "finalCalls",
        "finalMarks",
        "piecesAppended",
        "marksAppended",
        "piecesTagged",
        "marksTagged",
      ],
      label,
      1,
    );
    if (
      expansion.rounds !== expansion.batches + 1 ||
      expansion.evaluatedCalls < expansion.finalCalls ||
      expansion.marksAppended < expansion.finalMarks
    )
      fail("incomplete work counts in " + label);
    for (const role of ["page", "template", "title", "final"]) {
      const usage = expansion.programs?.[role];
      checkCounts(usage, ["programs", "nodes", "rangesRead", "positionsRead"], label + "/" + role);
      if (usage.nodes < Math.max(usage.programs, usage.rangesRead, usage.positionsRead))
        fail("invalid program usage in " + label);
      if (role !== "final" && usage.positionsRead)
        fail("unexpected position reads during preprocessing in " + label);
    }
    const { page, template, title, final } = expansion.programs;
    if (
      row.callScans !== page.programs + template.programs + title.programs ||
      row.callRanges < row.callScans ||
      row.scans !== final.programs ||
      page.programs !== 1 ||
      final.programs !== 1 ||
      !page.rangesRead ||
      !final.rangesRead
    )
      fail("incomplete program counts in " + label);
    if (name === "expand-dynamic" && !title.programs) fail("missing dynamic name compilation");
    const limits = workLimits[name];
    if (limits) {
      if (expansion.batches !== limits.batches || expansion.finalCalls !== limits.finalCalls)
        fail("unexpected batch or invocation count in " + label);
      if (expansion.evaluatedCalls > limits.maxEvaluated)
        fail(
          `beginCall count in ${label} reached ${expansion.evaluatedCalls}, limit ${limits.maxEvaluated}`,
        );
    }
  }
}

try {
  readFileSync(SUMMARY, "utf8");
} catch {
  fail("missing summary.md");
}

console.log(
  `Benchmark report valid: ${report.fixtures.length} fixtures, ${report.sampling.samples} samples per stage, ${report.costs.length} cost observations, node ${report.environment.node}.`,
);
