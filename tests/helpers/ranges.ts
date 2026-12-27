import recordedRanges from "../fixtures/oracle/ranges.json";
import { MINIMUM_CONFIG, ZH_CONFIG } from "./configs";
import type { WikitextSyntaxNode } from "react-wikitext/parse";
import type { ParserConfig } from "react-wikitext/configs";
import { parse } from "./parse";

type RecordedRanges = Record<string, { default: string[]; minimum?: string[]; zhwiki?: string[] }>;
function oracleRanges(source: string, config?: ParserConfig) {
  const profiles = (recordedRanges as RecordedRanges)[source];
  if (!profiles) throw new Error("Missing recorded syntax ranges.");
  const key = config === MINIMUM_CONFIG ? "minimum" : config === ZH_CONFIG ? "zhwiki" : "default";
  return (profiles[key] ?? profiles.default).map((row) => {
    const [path, type, start, end] = row.split(" ") as [string, string, string, string];
    return { path, node: { type, range: [Number(start), Number(end)] as [number, number] } };
  });
}

interface RangeDifference {
  path: string;
  type: string;
  actualPath: string;
  actualType: string;
  expected: [number, number];
  actual: [number, number];
  zeroLength: boolean;
}

/** 对照样本使用子节点下标组成的路径，独立于解析器分配的节点 ID。 */
export function flattenSyntax(
  root: WikitextSyntaxNode,
  path = "0",
): Array<{ node: WikitextSyntaxNode; path: string }> {
  const result = [{ node: root, path }];
  for (const [index, child] of root.children.entries()) {
    result.push(...flattenSyntax(child, `${path}.${index}`));
  }
  return result;
}

export function compareRanges(source: string, config: ParserConfig | undefined): RangeDifference[] {
  const doc = parse(source, { config });
  if (!doc.syntax) throw new Error("compareRanges requires retainSyntax.");
  const differences: RangeDifference[] = [];
  const oracleNodes = oracleRanges(doc.source, config);
  const actualNodes = flattenSyntax(doc.syntax);

  for (let index = 0; index < Math.max(oracleNodes.length, actualNodes.length); index++) {
    const expected = oracleNodes[index];
    const actual = actualNodes[index];
    const range = expected?.node.range;
    const actualRange = actual?.node.range;
    if (
      !expected ||
      !actual ||
      expected.path !== actual.path ||
      expected.node.type !== actual.node.type ||
      range?.[0] !== actualRange?.[0] ||
      range?.[1] !== actualRange?.[1]
    ) {
      differences.push({
        path: expected?.path ?? actual?.path ?? String(index),
        type: expected?.node.type ?? "missing",
        actualPath: actual?.path ?? "missing",
        actualType: actual?.node.type ?? "missing",
        expected: range ?? [-1, -1],
        actual: actualRange ? [actualRange[0], actualRange[1]] : [-1, -1],
        zeroLength: !!range && range[0] === range[1],
      });
    }
  }
  return differences;
}
