import { describe, expect, it } from "vitest";
import { buildSyntaxTree } from "@/parse/buildSyntax";
import type { TokenLike } from "@/parse/loadParser";
import { parseWikitext, WikitextParseError } from "@/parse";
import { flattenNodes, toPlainText } from "@/ast";
import { parse } from "../helpers/parse";

describe("semantic AST construction", () => {
  it("records typed semantic nodes and child order", () => {
    const doc = parse("text\n\n{{Tpl|a=1}}");
    expect(doc.ast.type).toBe("root");
    expect(doc.ast.children.map((node) => node.type)).toEqual(["paragraph", "template"]);
    const template = doc.ast.children[1]!;
    expect(template.type).toBe("template");
    if (template.type !== "template") {
      return;
    }
    expect(template.name).toBe("Template:Tpl");
    expect(template.displayName).toBe("Tpl");
    expect(template.children[0]?.type).toBe("templateParameter");
  });

  it("emits generated lineBreak nodes for extra blank lines", () => {
    const doc = parse("a\n\n\nb");
    expect(doc.ast.children.map((node) => node.type)).toEqual(["paragraph", "paragraph"]);
    const second = doc.ast.children[1];
    if (second?.type !== "paragraph") {
      throw new Error("expected a paragraph");
    }
    expect(second.children.map((node) => node.type)).toEqual(["lineBreak", "text"]);
    const lineBreak = second.children[0]!;
    expect(lineBreak.origin).toBeUndefined();
    expect(lineBreak.id).not.toBe("");
    expect(toPlainText(lineBreak)).toBe("");
  });

  it("uses path ids and produces unique ids", () => {
    const doc = parse("== H ==\ntext");
    const ids = flattenNodes(doc.ast).map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("0");
    expect(ids[1]).toBe("0.0");
  });

  it("orders sibling origins without overlap", () => {
    const doc = parse("a [[b]] {{c|d=1}}\n== e ==");
    let previousEnd = 0;
    for (const child of doc.ast.children) {
      expect(child.origin?.start ?? 0).toBeGreaterThanOrEqual(previousEnd);
      const range = child.origin
        ? ([child.origin.start, child.origin.end] as const)
        : ([0, 0] as const);
      expect(range[1]).toBeGreaterThanOrEqual(range[0]);
      previousEnd = range[1];
    }
  });

  it("throws SOURCE_TOO_COMPLEX when the semantic budget is exceeded", () => {
    expect(() => parseWikitext("a [[b]]", { maxSemanticNodes: 2 })).toThrowError(
      WikitextParseError,
    );
    try {
      parseWikitext("a [[b]]", { maxSemanticNodes: 2 });
    } catch (error) {
      expect((error as WikitextParseError).code).toBe("SOURCE_TOO_COMPLEX");
    }
  });

  it("throws SOURCE_TOO_COMPLEX when syntax nesting is too deep", () => {
    let token: TokenLike = { type: "leaf", toString: () => "", getRelativeIndex: () => 0 };
    for (let index = 0; index < 1_500; index++) {
      const child = token;
      token = {
        type: "nested",
        childNodes: [child],
        toString: () => "",
        getRelativeIndex: () => 0,
      };
    }
    const rootToken: TokenLike = {
      type: "root",
      childNodes: [token],
      toString: () => "",
      getRelativeIndex: () => 0,
    };
    expect(() => buildSyntaxTree(rootToken, "")).toThrowError(WikitextParseError);
  });

  it("applies constructor budgets to the root and stops before later siblings", () => {
    const leaf: TokenLike = { type: "text", toString: () => "a", getRelativeIndex: () => 0 };
    const nested: TokenLike = {
      type: "paragraph",
      childNodes: [leaf],
      toString: () => "a",
      getRelativeIndex: () => 0,
    };
    let siblingVisited = false;
    const sibling: TokenLike = {
      type: "text",
      getRelativeIndex: () => 0,
      toString: () => {
        siblingVisited = true;
        return "b";
      },
    };
    const rootToken: TokenLike = {
      type: "root",
      childNodes: [nested, sibling],
      toString: () => "ab",
      getRelativeIndex: () => 0,
    };
    expect(() => buildSyntaxTree(rootToken, "ab", { maxSyntaxNodes: 2 })).toThrowError(
      WikitextParseError,
    );
    expect(siblingVisited).toBe(false);
  });

  it("allows the exact node budget and counts the root at depth zero", () => {
    const rootToken: TokenLike = {
      type: "root",
      childNodes: [
        { type: "text", toString: () => "a", getRelativeIndex: () => 0 },
        { type: "text", toString: () => "b", getRelativeIndex: () => 0 },
      ],
      toString: () => "ab",
      getRelativeIndex: () => 0,
    };
    expect(buildSyntaxTree(rootToken, "ab", { maxSyntaxNodes: 3 }).children).toHaveLength(2);
    expect(() => buildSyntaxTree(rootToken, "ab", { maxSyntaxNodes: 2 })).toThrowError(
      WikitextParseError,
    );
    expect(buildSyntaxTree(rootToken, "ab", { maxDepth: 1 }).type).toBe("root");
    expect(() => buildSyntaxTree(rootToken, "ab", { maxDepth: 0 })).toThrowError(
      WikitextParseError,
    );
  });

  it("keeps template parameters traversable instead of a scalar dictionary", () => {
    const doc = parse("{{Tpl|a=1|2}}");
    const template = flattenNodes(doc.ast).find((node) => node.type === "template");
    expect(template?.type).toBe("template");
    if (template?.type !== "template") {
      return;
    }
    expect(template.children.map((child) => child.type)).toEqual([
      "templateParameter",
      "templateParameter",
    ]);
    const [named, anonymous] = template.children;
    expect(named?.type === "templateParameter" ? named.name : undefined).toBe("a");
    expect(anonymous?.type === "templateParameter" ? anonymous.anonymous : undefined).toBe(true);
    expect(anonymous?.type === "templateParameter" ? anonymous.index : undefined).toBe(1);
  });

  it("keeps comment-only lines inside a list and attaches comments once", () => {
    const doc = parse("* a\n<!-- c -->\n* b");
    expect(doc.ast.children.map((node) => node.type)).toEqual(["list"]);
    const list = doc.ast.children[0]!;
    if (list.type !== "list") {
      throw new Error("expected a list");
    }
    expect(list.children.map((node) => node.type)).toEqual(["listItem", "listItem"]);
    const [first, second] = list.children;
    expect(first?.type === "listItem" ? first.children.map((node) => node.type) : []).toEqual([
      "text",
      "comment",
    ]);
    expect(second?.type === "listItem" ? second.children.map((node) => node.type) : []).toEqual([
      "text",
    ]);
    expect(flattenNodes(doc.ast).filter((node) => node.type === "comment")).toHaveLength(1);
  });

  it("attaches a comment before a following list marker to that item", () => {
    const doc = parse("* a\n<!-- c -->* b");
    const list = doc.ast.children[0]!;
    if (list.type !== "list") {
      throw new Error("expected a list");
    }
    expect(list.children).toHaveLength(2);
    const second = list.children[1]!;
    expect(second.type === "listItem" ? second.children.map((node) => node.type) : []).toEqual([
      "comment",
      "text",
    ]);
  });

  it("keeps comments before the list start and after the list end outside the list", () => {
    const leading = parse("<!-- c -->* a\n* b");
    expect(leading.ast.children.map((node) => node.type)).toEqual(["comment", "list"]);
    const trailing = parse("* a\n<!-- c -->");
    expect(trailing.ast.children.map((node) => node.type)).toEqual(["list", "comment"]);
  });

  it("does not turn a swallowed comment line into extra whitespace", () => {
    const doc = parse("a\n<!-- c -->\nb");
    const paragraph = doc.ast.children[0];
    if (paragraph?.type !== "paragraph") {
      throw new Error("expected a paragraph");
    }
    expect(toPlainText(paragraph)).toBe("a b");
  });

  it.each([
    ["<ref>", "</ref>"],
    ["before <ref>", "</ref> after"],
  ])("reports a nested table in %s only once", (before, after) => {
    const doc = parse(`${before}\n{|\n| a\n| {|\n| inner\n|}\n|}\n${after}`);
    expect(
      doc.diagnostics.filter((diagnostic) => diagnostic.code === "NESTED_TABLE_UNSUPPORTED"),
    ).toHaveLength(1);
    expect(
      flattenNodes(doc.ast).filter(
        (node) => node.type === "unknown" && node.reason === "nestedTableUnsupported",
      ),
    ).toHaveLength(1);
  });
});
