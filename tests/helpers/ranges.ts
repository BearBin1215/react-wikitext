import recordedRanges from "../fixtures/oracle/ranges.json";
import { MINIMUM_CONFIG, ZH_CONFIG } from "./configs";
import type { WikitextParsedSnapshot, WikitextSyntaxNode } from "react-wikitext/parse";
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
export interface RangeDifference {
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

function compareSyntaxRanges(
  doc: WikitextParsedSnapshot,
  config?: ParserConfig,
): RangeDifference[] {
  if (!doc.syntax) {
    throw new Error("compareSyntaxRanges requires retainSyntax.");
  }

  const differences: RangeDifference[] = [];
  const oracleNodes = oracleRanges(doc.source, config);
  const actualNodes = flattenSyntax(doc.syntax);

  for (let index = 0; index < Math.max(oracleNodes.length, actualNodes.length); index++) {
    const expected = oracleNodes[index];
    const actual = actualNodes[index];
    if (!expected || !actual) {
      differences.push({
        path: expected?.path ?? actual?.path ?? String(index),
        type: expected?.node.type ?? "missing",
        actualPath: actual?.path ?? "missing",
        actualType: actual?.node.type ?? "missing",
        expected: expected?.node.range ?? [-1, -1],
        actual: actual?.node.range ? [actual.node.range[0], actual.node.range[1]] : [-1, -1],
        zeroLength: false,
      });
      continue;
    }
    const expectedRange = expected.node.range;
    const actualRange: [number, number] = [actual.node.range[0], actual.node.range[1]];
    const expectedType = expected.node.type;
    if (
      expected.path !== actual.path ||
      expectedType !== actual.node.type ||
      expectedRange[0] !== actualRange[0] ||
      expectedRange[1] !== actualRange[1]
    ) {
      differences.push({
        path: expected.path,
        type: expectedType,
        actualPath: actual.path,
        actualType: actual.node.type,
        expected: expectedRange,
        actual: actualRange,
        zeroLength: expectedRange[0] === expectedRange[1],
      });
    }
  }
  return differences;
}

export function compareRanges(
  source: string,
  config?: ParserConfig,
  pageName = "Demo",
): RangeDifference[] {
  const normalized = source.replace(/\r\n?/gu, "\n");
  const doc = parse(normalized, config ? { config, pageName } : { pageName });
  return compareSyntaxRanges(doc, config);
}
