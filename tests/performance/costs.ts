import { Buffer } from "node:buffer";
import { Session } from "node:inspector/promises";
import { vi } from "vitest";
import * as output from "@/core/source/output";
import * as syntax from "@/expand/syntax";
import type { SyntaxRecord } from "@/syntax/model";
import type { WikitextParser } from "react-wikitext/parse";
import { compileWikitext } from "../helpers/expand";
import { measureHeap } from "./heap";

interface CostInput {
  name: string;
  source: string;
  templates?: Record<string, string>;
  expectedSource?: string;
}

/** 每个比较键单独等待模板，后续的独立函数只需探测一遍。 */
export function switchCostInputs(length: number): CostInput[] {
  const indices = Array.from({ length }, (_, index) => index);
  const templates = Object.fromEntries(indices.map((i) => [`Template:K${i}`, "no"]));
  const keys = indices.map((i) => `{{K${i}}}`).join("|");
  const suffix = indices.map((i) => `{{uc:t${i}}}`).join("");
  const selection = `{{#switch:yes|${keys}|x={{Unused}}|#default=ok}}`;
  const source = selection + suffix;
  const expectedSource = "ok" + indices.map((i) => `T${i}`).join("");
  return [
    { name: "expand-switch-page", source, templates, expectedSource },
    {
      name: "expand-switch-template",
      source: "{{T|{{Unused}}}}",
      templates: { ...templates, "Template:T": source },
      expectedSource,
    },
    { name: "expand-switch-pair", source: selection.repeat(2), templates, expectedSource: "okok" },
  ];
}

const modes = ["compile", "parse", "retainSyntax", "expand"] as const;
type Mode = (typeof modes)[number];

function run(parser: WikitextParser, { source, templates }: CostInput, mode: Mode) {
  if (mode === "compile") return parser.compile(source).syntax;
  if (mode === "expand") return compileWikitext(source, { parser, templates });
  return parser.parse(source, { retainSyntax: mode === "retainSyntax" });
}

async function measureModeHeap(parser: WikitextParser, input: CostInput, mode: Mode) {
  const { value, heap } = await measureHeap(() => run(parser, input, mode));
  // 序列化在 GC 采样结束后进行。编译只统计语法树，展开只统计最终解析快照。
  const jsonBytes = Buffer.byteLength(JSON.stringify("snapshot" in value ? value.snapshot : value));
  return { ...heap, jsonBytes };
}

function syntaxUsage() {
  return { programs: 0, nodes: 0, rangesRead: 0, positionsRead: 0 };
}

/** 编译后记录节点实际读取的区间和行列。保留解析器的对象身份，避免退回适配器路径。 */
function observePrograms() {
  const programs = {
    page: syntaxUsage(),
    template: syntaxUsage(),
    title: syntaxUsage(),
    final: syntaxUsage(),
  };
  function observe(root: SyntaxRecord, usage: ReturnType<typeof syntaxUsage>) {
    usage.programs++;
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      pending.push(...node.children);
      usage.nodes++;
      for (const field of ["range", "position"] as const) {
        if (!(field in node)) continue;
        const value = Reflect.get(node, field);
        let read = false;
        Object.defineProperty(node, field, {
          get() {
            if (!read) {
              read = true;
              if (field === "range") usage.rangesRead++;
              else usage.positionsRead++;
            }
            return value;
          },
        });
      }
    }
  }
  const { compileCalls, compileSyntax } = syntax;
  const calls = vi.spyOn(syntax, "compileCalls").mockImplementation((...args) => {
    const program = compileCalls(...args);
    const id = args[3].sourceId;
    const usage =
      id === undefined
        ? programs.title
        : id.startsWith("normalized:")
          ? programs.page
          : programs.template;
    observe(program.syntax, usage);
    return program;
  });
  const body = vi.spyOn(syntax, "compileSyntax").mockImplementation((...args) => {
    const program = compileSyntax(...args);
    observe(program.syntax, programs.final);
    return program;
  });
  return {
    programs,
    restore() {
      body.mockRestore();
      calls.mockRestore();
    },
  };
}

/** 按处理的条目计数，包含复用的对象。 */
function countEntries(calls: readonly [output.WikitextOutput, ...unknown[]][]) {
  let pieces = 0;
  let marks = 0;
  for (const [part] of calls) {
    pieces += part.pieces.length;
    marks += part.marks.length;
  }
  return { pieces, marks };
}

async function observeExpansion(parser: WikitextParser, input: CostInput) {
  const { programs, restore } = observePrograms();
  const append = vi.spyOn(output.OutputBuffer.prototype, "append");
  const tag = vi.spyOn(output, "tagInvocation");
  try {
    const result = await compileWikitext(input.source, {
      parser,
      templates: input.templates,
    });
    if (input.expectedSource !== undefined && result.snapshot.source !== input.expectedSource)
      throw new Error("Unexpected expanded text in " + input.name);
    const { invocations } = result.snapshot.graph;
    const appended = countEntries(append.mock.calls);
    const tagged = countEntries(tag.mock.calls);
    return {
      status: result.status,
      programs,
      batches: result.stats.batches,
      finalCalls: invocations.length,
      finalMarks: invocations.reduce((sum, call) => sum + call.outputs.length, 0),
      piecesAppended: appended.pieces,
      marksAppended: appended.marks,
      piecesTagged: tagged.pieces,
      // 每次 tagInvocation 还写入当前调用自身的标记。
      marksTagged: tagged.marks + tag.mock.calls.length,
    };
  } finally {
    restore();
    tag.mockRestore();
    append.mockRestore();
  }
}

/** V8 按脚本和函数名报告同步函数入口次数。每次读取后计数归零。 */
async function observeWork(session: Session, parser: WikitextParser, input: CostInput, mode: Mode) {
  const expansion = mode === "expand" ? await observeExpansion(parser, input) : undefined;
  if (!expansion) await run(parser, input, mode);
  const { result } = await session.post("Profiler.takePreciseCoverage");
  function count(path: string, name: string) {
    const script = result.find((entry) => entry.url.endsWith("/src/" + path + ".ts"));
    const matches = script?.functions.filter((fn) => fn.functionName === name) ?? [];
    if (matches.length > 1) throw new Error(`Ambiguous counter for ${path}.${name}`);
    return matches[0]?.ranges[0]?.count ?? 0;
  }
  return {
    scans: count("parser/scanner/scan", "scanSyntax"),
    ranges: count("parser/scanner/scan", "scanRange"),
    callScans: count("parser/scanner/scan", "scanCalls"),
    callRanges: count("parser/scanner/scan", "scanCallRange"),
    markers: count("parser/scanner/scan", "marker"),
    separators: count("parser/scanner/pairs", "findSeparator"),
    pairLookups: count("parser/scanner/pairs", "originalClose"),
    positions: count("core/source/position", "position"),
    ...(expansion && {
      expansion: {
        ...expansion,
        rounds: count("expand/evaluate", "evaluate"),
        evaluatedCalls: count("expand/evaluate", "beginCall"),
        buffers: count("core/source/output", "OutputBuffer"),
      },
    }),
  };
}

/** 独立于耗时采样，先完成全部堆测量，再开启精确覆盖率和访问计数。 */
export async function measureCosts(parser: WikitextParser, inputs: CostInput[]) {
  const samples = [];
  for (const input of inputs) {
    for (const mode of modes) {
      samples.push({ input, mode, heap: await measureModeHeap(parser, input, mode) });
    }
  }
  const rows = [];
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
    for (const { input, mode, heap } of samples) {
      const work = await observeWork(session, parser, input, mode);
      rows.push({ name: input.name, mode, heap, ...work });
    }
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
  return rows;
}

export function costSummary(rows: Awaited<ReturnType<typeof measureCosts>>) {
  const lines = [
    "",
    "## Scan and heap observations",
    "",
    "Each mode runs once for heap readings and separately for function counts. Observed peak growth is a lower bound based on entry, exit and GC boundaries. Estimated allocation adds observed reclaimed bytes to net growth. With no collections both use only entry and exit readings.",
    "",
    "Post-GC change compares heap usage before the run and after a forced collection with the result still reachable. It includes runtime noise and can be negative. Forced collections are outside the measured run. JSON bytes cover only the syntax tree for compile and the parsed snapshot for the other modes.",
    "",
    "The deep inputs exercise partial expansion with default limits and no template definitions. All other inputs should expand completely.",
    "",
    "| Fixture | Mode | Scans (body / calls) | Ranges (body / calls) | Marker checks | Separator searches | Pair lookups | Position calls | GCs | Observed peak growth (B) | Estimated allocation (B) | Post-GC change (B) | JSON (B) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const { heap } = row;
    lines.push(
      `| ${row.name} | ${row.mode} | ${row.scans} / ${row.callScans} | ${row.ranges} / ${row.callRanges} | ${row.markers} | ${row.separators} | ${row.pairLookups} | ${row.positions} | ${heap.collections} | ${heap.peak - heap.start} | ${heap.allocatedEstimate} | ${heap.afterGc - heap.start} | ${heap.jsonBytes} |`,
    );
  }
  lines.push(
    "",
    "## Expansion across all evaluation rounds",
    "",
    "Evaluated calls count beginCall entries, including lookahead. Final calls count committed invocation records. The switch fixtures fetch one template per key, followed by independent calls or a second switch with the same keys.",
    "",
    "Appends and tags count entries processed, including reused objects. Program usage counts distinct nodes whose ranges or positions were read after compilation. See report.json for a breakdown by page, template, dynamic title and final body.",
    "",
    "| Fixture | Status | Batches | Rounds | Evaluated calls | Final calls | Pieces appended / tagged | Marks appended / tagged | Final marks | Preprocessing nodes / ranges read / positions read | Final nodes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const { name, expansion: e } of rows) {
    if (!e) continue;
    const { page, template, title, final } = e.programs;
    const total = (key: keyof typeof page) => page[key] + template[key] + title[key];
    lines.push(
      `| ${name} | ${e.status} | ${e.batches} | ${e.rounds} | ${e.evaluatedCalls} | ${e.finalCalls} | ${e.piecesAppended} / ${e.piecesTagged} | ${e.marksAppended} / ${e.marksTagged} | ${e.finalMarks} | ${total("nodes")} / ${total("rangesRead")} / ${total("positionsRead")} | ${final.nodes} |`,
    );
  }
  return lines;
}
