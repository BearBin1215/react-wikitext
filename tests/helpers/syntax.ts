import { expect } from "vitest";
import {
  WikitextParseError,
  type WikitextSyntaxNode,
  type WikitextSyntaxRoot,
} from "react-wikitext/parse";
import { createPositionIndex } from "@/core/source/position";

export function syntaxNodes(root: WikitextSyntaxNode): WikitextSyntaxNode[] {
  const result: WikitextSyntaxNode[] = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    result.push(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return result;
}

export function expectSyntaxRanges(source: string, nodes: readonly WikitextSyntaxNode[]): void {
  for (const node of nodes) {
    expect(node.position.start.offset).toBe(node.range[0]);
    expect(node.position.end.offset).toBe(node.range[1]);
    if (node.type === "text") expect(node.props.data).toBe(source.slice(...node.range));
    let offset = node.range[0];
    for (const child of node.children) {
      expect(child.range[0]).toBeGreaterThanOrEqual(offset);
      expect(child.range[1]).toBeLessThanOrEqual(node.range[1]);
      offset = child.range[1];
    }
  }
}

export function emptySyntax(source: string): WikitextSyntaxRoot {
  return {
    id: "0",
    type: "root",
    range: [0, source.length],
    position: createPositionIndex(source).position([0, source.length]),
    props: {},
    attributes: [],
    children: [],
  };
}

export function parseError(run: () => unknown): WikitextParseError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(WikitextParseError);
    return error as WikitextParseError;
  }
  throw new Error("Expected a WikitextParseError.");
}
