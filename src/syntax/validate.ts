import { isRecord } from "../core/guards";
import { WikitextParseError } from "../core/errors";
import type { ResolvedParseLimits } from "../core/limits";
import type { WikitextRange } from "../core/source/types";
import type { WikitextSyntaxRoot } from "./model";
import { createPositionIndex, type PositionIndex } from "../core/source/position";

function invalid(reason: string): never {
  throw new WikitextParseError("PARSE_FAILED", "Invalid syntax tree. " + reason);
}

function within(value: unknown, start: number, end: number): value is WikitextRange {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isSafeInteger(value[0]) &&
    Number.isSafeInteger(value[1]) &&
    start <= value[0] &&
    value[0] <= value[1] &&
    value[1] <= end
  );
}

function matches(point: unknown, offset: number, positions: PositionIndex): boolean {
  if (!isRecord(point) || point.offset !== offset) return false;
  const expected = positions.point(offset);
  return point.line === expected.line && point.column === expected.column;
}

function scalar(value: unknown): boolean {
  return typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
}

/** 自定义适配器与恢复的语法快照共用契约。每层只保存尚未处理的兄弟节点和边界。 */
export function validateSyntaxTree(
  root: unknown,
  source: string,
  limits: Pick<ResolvedParseLimits, "maxSyntaxNodes" | "maxDepth">,
  positions = createPositionIndex(source),
): asserts root is WikitextSyntaxRoot {
  if (!isRecord(root) || root.type !== "root") invalid("Expected a root node.");
  const ids = new Set<string>();
  const stack = [{ nodes: [root] as unknown[], index: 0, start: 0, end: source.length }];
  while (stack.length) {
    const depth = stack.length - 1;
    const frame = stack[depth]!;
    if (frame.index === frame.nodes.length) {
      stack.pop();
      continue;
    }
    if (ids.size >= limits.maxSyntaxNodes || depth > limits.maxDepth) {
      const reason = depth > limits.maxDepth ? "nesting depth" : "node count";
      throw new WikitextParseError(
        "SOURCE_TOO_COMPLEX",
        "Syntax " + reason + " exceeds the limit.",
      );
    }
    const node = frame.nodes[frame.index++];
    if (
      !isRecord(node) ||
      typeof node.type !== "string" ||
      typeof node.id !== "string" ||
      ids.has(node.id)
    ) {
      invalid("Expected a node with a type and a unique id.");
    }
    ids.add(node.id);
    const { range, position, props, attributes, children } = node;
    if (!within(range, frame.start, frame.end)) invalid("Invalid or overlapping node range.");
    const [start, end] = range;
    frame.start = end;
    if (
      !isRecord(position) ||
      !matches(position.start, start, positions) ||
      !matches(position.end, end, positions)
    ) {
      invalid("Node position does not match its range.");
    }
    if (!isRecord(props) || !Object.values(props).every(scalar))
      invalid("Invalid node properties.");
    if (node.nameParts !== undefined) {
      if (
        (node.type !== "template-name" && node.type !== "link-target") ||
        !Array.isArray(node.nameParts)
      )
        invalid("Invalid title parts.");
      let cursor = start;
      for (const part of node.nameParts) {
        if (typeof part === "string") continue;
        if (!within(part, cursor, end)) invalid("Invalid title range.");
        cursor = part[1];
      }
    }
    if (!Array.isArray(attributes) || !Array.isArray(children))
      invalid("Expected attributes and children arrays.");
    for (const attribute of attributes) {
      if (
        !isRecord(attribute) ||
        typeof attribute.name !== "string" ||
        (attribute.value !== null && typeof attribute.value !== "string") ||
        !within(attribute.range, start, end)
      ) {
        invalid("Invalid attribute or attribute range.");
      }
    }
    if (children.length) stack.push({ nodes: children, index: 0, start, end });
  }
}
