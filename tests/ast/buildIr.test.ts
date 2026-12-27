import { describe, expect, it } from "vitest";
import { createWikiparser, parseWikitext, WikitextParseError } from "react-wikitext/parse";
import { flattenNodes, toPlainText } from "react-wikitext/ast";
import { parse } from "../helpers/parse";
import { flattenSyntax } from "../helpers/ranges";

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

  it("assigns unique ids within each tree and links origins to syntax nodes", () => {
    const doc = parse("intro\n\n== H ==\n[[A|label]]");
    const semantic = flattenNodes(doc.ast);
    const syntax = flattenSyntax(doc.syntax!).map(({ node }) => node);
    for (const nodes of [semantic, syntax]) {
      const ids = nodes.map((node) => node.id);
      expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
      expect(new Set(ids).size).toBe(nodes.length);
    }
    const byId = new Map(syntax.map((node) => [node.id, node]));
    for (const node of semantic) {
      if (node.origin?.syntaxId !== undefined) {
        expect(byId.has(node.origin.syntaxId)).toBe(true);
      }
    }
    const heading = semantic.find((node) => node.type === "heading")!;
    expect(byId.get(heading.origin!.syntaxId!)?.type).toBe("heading");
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
    const source = "{{T|".repeat(1_500) + "x" + "}}".repeat(1_500);
    expect(() => createWikiparser().compile(source)).toThrowError(
      expect.objectContaining({ code: "SOURCE_TOO_COMPLEX" }),
    );
  });

  it("counts syntax fields even when they are empty", () => {
    const parser = createWikiparser();
    expect(() => parser.compile("{{T|}}", { maxSyntaxNodes: 7 })).toThrowError(WikitextParseError);
    expect(parser.compile("{{T|}}", { maxSyntaxNodes: 8 }).syntax.children).toHaveLength(1);
  });

  it("allows the exact node budget and counts the root at depth zero", () => {
    const parser = createWikiparser();
    expect(parser.compile("a", { maxDepth: 1, maxSyntaxNodes: 2 }).syntax.children).toHaveLength(1);
    expect(() => parser.compile("a", { maxSyntaxNodes: 1 })).toThrowError(WikitextParseError);
    expect(() => parser.compile("[[A]]", { maxDepth: 2 })).toThrowError(WikitextParseError);
    expect(parser.compile("[[A]]", { maxDepth: 3 }).syntax.type).toBe("root");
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
