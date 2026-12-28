// @vitest-environment node
import { expect, it } from "vitest";
import { createWikiparser } from "react-wikitext/parse";
import { ZH_CONFIG } from "../helpers/configs";
import { measureWork } from "./costs";
import { deepInputCases } from "./deep-inputs";
import { expansionWork } from "./expansion-work";

const parser = createWikiparser({ config: ZH_CONFIG });
const scanCases = [
  ...deepInputCases.filter((input) => input.timed),
  { name: "incomplete-links", source: "[[A|{{X|__TOC__https://e.test\n".repeat(200) },
  { name: "incomplete-headings", source: "== [[A|x ==\n".repeat(200) },
  { name: "protected-toc", source: "== [[X{{#unknown:__TOC__}}Y]] ==\n".repeat(200) },
];

it.each(scanCases)("$name 扫描工作量受源码长度约束", async (input) => {
  const [work] = await measureWork(parser, [{ input, mode: "parse" }]);
  expect(work).toMatchObject({ scans: 1, callScans: 0, callRanges: 0, positions: 0 });
  const { ranges, markers, separators, pairLookups } = work!;
  const length = input.source.length;
  expect(ranges).toBeGreaterThan(0);
  expect(ranges).toBeLessThanOrEqual(length);
  expect(markers).toBeGreaterThan(0);
  expect(markers).toBeLessThanOrEqual(length);
  if ("depth" in input) expect(separators).toBeGreaterThan(0);
  expect(separators).toBeLessThanOrEqual(length);
  expect(pairLookups).toBeGreaterThan(0);
  expect(pairLookups).toBeLessThanOrEqual(length * 3);
});

it.each(expansionWork)("$name 恢复求值不重做已提交的调用", async (input) => {
  const [work] = await measureWork(parser, [{ input, mode: "expand" }]);
  const { batches, finalCalls, maxEvaluated } = input.limits;
  expect(work).toMatchObject({
    scans: 1,
    callScans: batches + 1,
    expansion: { status: "complete", batches, rounds: batches + 1, finalCalls },
  });
  const evaluated = work!.expansion!.evaluatedCalls;
  expect(evaluated).toBeGreaterThanOrEqual(finalCalls);
  expect(evaluated).toBeLessThanOrEqual(maxEvaluated);
});
