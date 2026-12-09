import { describe, expect, it } from "vitest";
import {
  flattenNodes,
  getSourceText,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
  type WikitextNode,
} from "@/ast";
import { parse } from "../helpers/parse";
import { MINIMUM_CONFIG } from "../helpers/configs";

function spanOf(node: WikitextNode | undefined): readonly [number, number] | undefined {
  return node?.origin ? [node.origin.start, node.origin.end] : undefined;
}

function texts(source: string): WikitextNode[] {
  const document = parse(source);
  return flattenNodes(document.ast).filter((node) => node.type === "text");
}

describe("semantic source positions", () => {
  it.each([false, true])(
    "keeps HTML boundary text and paragraph origins through restore (retainSyntax=%s)",
    (retainSyntax) => {
      const source = "<div>first\r\nsecond\r\nthird\r\nlast</div>";
      const original = parse(source, { retainSyntax });
      const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(original));
      for (const snapshot of [original, restored]) {
        const container = snapshot.ast.children[0];
        expect(container?.type).toBe("htmlElement");
        if (container?.type !== "htmlElement") {
          throw new Error("expected an HTML container");
        }
        expect(container.children.map((node) => node.type)).toEqual(["text", "paragraph", "text"]);
        expect(container.children.map((node) => getSourceText(snapshot, node))).toEqual([
          "first",
          "second\nthird",
          "last",
        ]);
      }
    },
  );

  it("keeps empty template parameters and following values at their source offsets", () => {
    const document = parse("{{T||a=|b=x}}");
    const parameters = flattenNodes(document.ast).filter(
      (node) => node.type === "templateParameter",
    );
    expect(parameters.map(spanOf)).toEqual([
      [4, 4],
      [5, 7],
      [8, 11],
    ]);
    expect(parameters.map((node) => getSourceText(document, node))).toEqual(["", "a=", "b=x"]);
    const value = flattenNodes(document.ast).find(
      (node) => node.type === "text" && node.value === "x",
    )!;
    expect(spanOf(value)).toEqual([10, 11]);
    expect(getSourceText(document, value)).toBe("x");
  });

  it("keeps file caption text on its own range in minimum config", () => {
    const source = "[[File:X.png|alt=Test|link=https://example.com/x|[[A|label]]]]";
    const document = parse(source, { config: MINIMUM_CONFIG });
    const label = flattenNodes(document.ast).find(
      (node) => node.type === "text" && node.value === "label",
    )!;
    expect(label).toBeDefined();
    expect(spanOf(label)).toEqual([source.indexOf("label"), source.indexOf("label") + 5]);
    expect(getSourceText(document, label)).toBe("label");
  });

  it("keeps trimmed heading text pointing at the real source", () => {
    const document = parse("==  Head  ==");
    const text = flattenNodes(document.ast).find((node) => node.type === "text");
    expect(text?.type).toBe("text");
    if (text?.type !== "text") {
      throw new Error("expected a text node");
    }
    expect(text.value).toBe("Head");
    expect(spanOf(text)).toEqual([4, 8]);
    expect(getSourceText(document, text)).toBe("Head");
  });

  it("advances the start of trimmed leading whitespace", () => {
    // 行首空格在文档根已是预格式化；容器行内内容的边缘空白仍由 trimInlinePieces 裁剪。
    const source = "<div> hello</div>";
    const document = parse(source);
    const [text] = texts(source);
    if (!text || text.type !== "text") {
      throw new Error("expected a text node");
    }
    expect(text.value).toBe("hello");
    expect(spanOf(text)).toEqual([6, 11]);
    expect(getSourceText(document, text)).toBe("hello");
  });

  it("ends a list at a non-list line and keeps both text ranges exact", () => {
    const source = "* a\nb";
    const document = parse(source);
    const nodes = texts(source);
    expect(nodes.map((node) => (node.type === "text" ? node.value : ""))).toEqual(["a", "b"]);
    const [head, tail] = nodes;
    if (!head || head.type !== "text" || !tail || tail.type !== "text") {
      throw new Error("expected two text nodes");
    }
    expect(spanOf(head)).toEqual([2, 3]);
    expect(spanOf(tail)).toEqual([4, 5]);
    expect(getSourceText(document, tail)).toBe("b");
  });

  it("keeps link labels and surrounding text on their own ranges", () => {
    const source = "[[A]] tail";
    const document = parse(source);
    const nodes = texts(source);
    expect(nodes.map((node) => (node.type === "text" ? node.value : ""))).toEqual(["A", " tail"]);
    expect(spanOf(nodes[0])).toEqual([2, 3]);
    expect(spanOf(nodes[1])).toEqual([5, 10]);
    expect(getSourceText(document, nodes[1]!)).toBe(" tail");
  });

  it("keeps emphasis and table cell ranges exact", () => {
    const emphasisDoc = parse("''a''");
    const emphasisText = texts("''a''")[0];
    expect(spanOf(emphasisText)).toEqual([2, 3]);
    expect(getSourceText(emphasisDoc, emphasisText!)).toBe("a");

    const tableDoc = parse("{|\n| a\n|}");
    const cellText = texts("{|\n| a\n|}")[0];
    expect(spanOf(cellText)).toEqual([5, 6]);
    expect(getSourceText(tableDoc, cellText!)).toBe("a");
  });
});
