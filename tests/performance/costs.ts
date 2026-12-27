import { Buffer } from "node:buffer";
import { Session } from "node:inspector/promises";
import { GCProfiler, type GCProfilerResult } from "node:v8";
import { vi } from "vitest";
import * as output from "@/core/source/output";
import type { WikitextSyntaxNode } from "react-wikitext/ast";
import type { WikitextParser } from "react-wikitext/parse";
import { compileWikitext } from "../helpers/expand";

interface CostInput {
  name: string;
  source: string;
  templates?: Record<string, string>;
}

const modes = ["compile", "parse", "retainSyntax", "expand"] as const;
type Mode = (typeof modes)[number];

function run(parser: WikitextParser, { source, templates }: CostInput, mode: Mode) {
  if (mode === "compile") return parser.compile(source).syntax;
  if (mode === "expand") return compileWikitext(source, { parser, templates });
  return parser.parse(source, { retainSyntax: mode === "retainSyntax" });
}

/** 仅在独立的基准进程内执行。GC 前后和开始、结束时的堆大小提供观测下界。 */
async function measureHeap(parser: WikitextParser, input: CostInput, mode: Mode) {
  if (!globalThis.gc) throw new Error("Heap measurement requires --expose-gc");
  const profiler = new GCProfiler();
  globalThis.gc();
  const start = process.memoryUsage().heapUsed;
  let value: Awaited<ReturnType<typeof run>>;
  let end: number;
  let profile: GCProfilerResult;
  profiler.start();
  try {
    value = await run(parser, input, mode);
    end = process.memoryUsage().heapUsed;
  } finally {
    profile = profiler.stop();
  }
  // 保持结果可达。额外的强制回收只用于观察返回后仍存活的堆，不参与分配量估算。
  globalThis.gc();
  const afterGc = process.memoryUsage().heapUsed;
  const { statistics } = profile;
  let peak = Math.max(start, end);
  let reclaimed = 0;
  for (const { beforeGC, afterGC } of statistics) {
    const before = beforeGC.heapStatistics.usedHeapSize;
    const after = afterGC.heapStatistics.usedHeapSize;
    peak = Math.max(peak, before, after);
    reclaimed += Math.max(0, before - after);
  }
  // 序列化在 GC 采样结束后进行。编译只统计语法树，展开只统计最终解析快照。
  const jsonBytes = Buffer.byteLength(JSON.stringify("snapshot" in value ? value.snapshot : value));
  return {
    start,
    end,
    peak,
    afterGc,
    collections: statistics.length,
    reclaimed,
    allocatedEstimate: Math.max(0, end - start + reclaimed),
    jsonBytes,
  };
}

function syntaxUsage() {
  return { programs: 0, nodes: 0, rangesRead: 0, positionsRead: 0 };
}

/** 只包装本次展开产生的程序。在编译完成后记录有多少节点实际被读取过区间和行列。 */
function observePrograms(parser: WikitextParser) {
  const programs = {
    page: syntaxUsage(),
    template: syntaxUsage(),
    title: syntaxUsage(),
    final: syntaxUsage(),
  };
  const observed: WikitextParser = {
    ...parser,
    compile(source, options) {
      const program = parser.compile(source, options);
      const id = options?.sourceId;
      const usage =
        id === undefined
          ? programs.title
          : id.startsWith("normalized:")
            ? programs.page
            : id.startsWith("effective:")
              ? programs.template
              : programs.final;
      usage.programs++;
      const pending: WikitextSyntaxNode[] = [program.syntax];
      while (pending.length) {
        const node = pending.pop()!;
        pending.push(...node.children);
        usage.nodes++;
        for (const field of ["range", "position"] as const) {
          const value = node[field];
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
      return program;
    },
  };
  return { observed, programs };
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
  const { observed, programs } = observePrograms(parser);
  const append = vi.spyOn(output.OutputBuffer.prototype, "append");
  const tag = vi.spyOn(output, "tagInvocation");
  try {
    const result = await compileWikitext(input.source, {
      parser: observed,
      templates: input.templates,
    });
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
    return script?.functions.find((fn) => fn.functionName === name)?.ranges[0]?.count ?? 0;
  }
  return {
    scans: count("parser/scanner/scan", "scanSyntax"),
    ranges: count("parser/scanner/scan", "scanRange"),
    markers: count("parser/scanner/scan", "marker"),
    separators: count("parser/scanner/pairs", "nextSeparator"),
    pairLookups: count("parser/scanner/pairs", "close"),
    positions: count("core/source/position", "position"),
    ...(expansion && {
      expansion: {
        ...expansion,
        rounds: count("expand/evaluate", "evaluate"),
        evaluatedCalls: count("expand/evaluate", "evaluateCall"),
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
      samples.push({ input, mode, heap: await measureHeap(parser, input, mode) });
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
    "The deep inputs exercise partial expansion with default limits and no template definitions. The article, chain, repeated calls and dynamic name use complete template tables.",
    "",
    "| Fixture | Mode | Scans | Ranges | Marker checks | Separator searches | Pair lookups | Position calls | GCs | Observed peak growth (B) | Estimated allocation (B) | Post-GC change (B) | JSON (B) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const { heap } = row;
    lines.push(
      `| ${row.name} | ${row.mode} | ${row.scans} | ${row.ranges} | ${row.markers} | ${row.separators} | ${row.pairLookups} | ${row.positions} | ${heap.collections} | ${heap.peak - heap.start} | ${heap.allocatedEstimate} | ${heap.afterGc - heap.start} | ${heap.jsonBytes} |`,
    );
  }
  lines.push(
    "",
    "## Expansion across all evaluation rounds",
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
