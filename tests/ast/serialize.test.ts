import { describe, expect, it } from "vitest";
import {
  AST_SCHEMA_VERSION,
  SYNTAX_SCHEMA_VERSION,
  WikitextError,
  findNodeById,
  flattenNodes,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
} from "react-wikitext/ast";
import { parseWikitext } from "react-wikitext/parse";
import { compileWikitext, parserThrowingOn } from "../helpers/expand";
import { parse } from "../helpers/parse";

function restoreError(value: unknown): WikitextError {
  try {
    restoreWikitextSnapshot(value);
  } catch (error) {
    expect(error).toBeInstanceOf(WikitextError);
    return error as WikitextError;
  }
  throw new Error("Expected restoring the document to fail.");
}

describe("document serialization", () => {
  it("round-trips a document with retained syntax", () => {
    const document = parse("== H ==\ntext");
    const serialized = JSON.parse(JSON.stringify(serializeWikitextSnapshot(document)));
    const restored = restoreWikitextSnapshot(serialized);
    expect(restored.source).toBe(document.source);
    expect(restored.ast).toEqual(document.ast);
    expect(restored.syntax).toEqual(document.syntax);
    expect(restored.meta).toEqual(document.meta);
    expect(restored.diagnostics).toEqual(document.diagnostics);
  });

  it("omits syntax when it was not retained", () => {
    const serialized = serializeWikitextSnapshot(parseWikitext("text"));
    expect(serialized.syntax).toBeUndefined();
    expect(serialized.syntaxSchemaVersion).toBeUndefined();
    expect(restoreWikitextSnapshot(serialized).syntax).toBeUndefined();
  });

  it.each(["[[Category:A|__TOC__]]", "[[File:A.png|alt=__TOC__]]"])(
    "checks the optional hidden TOC marker in %s",
    (source) => {
      const snapshot = serializeWikitextSnapshot(parseWikitext(source));
      const owner = flattenNodes(snapshot.ast).find(
        (n) => n.type === "category" || n.type === "file",
      )!;
      expect(owner.hiddenToc).toBe(true);
      Object.assign(owner, { hiddenToc: "true" });
      expect(restoreError(snapshot).code).toBe("INVALID_DOCUMENT");
      Reflect.deleteProperty(owner, "hiddenToc");
      expect(restoreWikitextSnapshot(snapshot).ast).toEqual(snapshot.ast);
    },
  );

  it.each([true, false])("round-trips deeply nested HTML with retainSyntax=%s", (retainSyntax) => {
    const source = "<span>".repeat(900) + "x" + "</span>".repeat(900);
    const parsed = parseWikitext(source, { retainSyntax });
    const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(parsed));
    expect(JSON.stringify(restored.ast)).toBe(JSON.stringify(parsed.ast));
    expect(restored.ast.children[0]).not.toBe(parsed.ast.children[0]);
    expect(JSON.stringify(restored.syntax)).toBe(JSON.stringify(parsed.syntax));
  });

  it("keeps references from semantic data to deeply nested syntax in the same copy", () => {
    const templates = "{{a|".repeat(325) + "x" + "}}".repeat(325);
    const html = "<span>".repeat(900) + "x" + "</span>".repeat(900);
    const parsed = parseWikitext(templates + "\n\n" + html, { retainSyntax: true });
    const ast = { ...parsed.ast, data: { syntax: parsed.syntax } };
    const copy = serializeWikitextSnapshot({ ...parsed, ast });
    expect(copy.syntax).not.toBe(parsed.syntax);
    expect(copy.ast.data!.syntax).toBe(copy.syntax);
  });

  it("preserves path-based ids in snapshots without retained syntax", () => {
    const serialized = JSON.parse(JSON.stringify(serializeWikitextSnapshot(parseWikitext("x"))));
    const paragraph = serialized.ast.children[0];
    const text = paragraph.children[0];
    serialized.ast.id = "0";
    paragraph.id = "0.0";
    text.id = "0.0.0";
    text.origin.syntaxId = "0.0";

    const restored = restoreWikitextSnapshot(serialized);
    expect(findNodeById(restored.ast, "0.0.0")).toEqual(text);
    expect(serializeWikitextSnapshot(restored)).toEqual(serialized);
  });

  it("defaults missing diagnostics to an empty list", () => {
    const serialized = serializeWikitextSnapshot(parseWikitext("text"));
    const restored = restoreWikitextSnapshot({ ...serialized, diagnostics: undefined });
    expect(restored.diagnostics).toEqual([]);
  });

  it("keeps the nested table diagnostic attached to its normalized source", () => {
    const snapshot = parseWikitext("{|\r\n| a\r\n| {|\r\n| inner\r\n|}\r\n|}");
    const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(snapshot));
    expect(restored.diagnostics).toMatchObject([
      {
        code: "NESTED_TABLE_UNSUPPORTED",
        location: { sourceId: snapshot.activeSourceId, start: 0, end: 22 },
      },
    ]);
  });

  it("checks diagnostic locations against their own sources, including fallback and template calls", async () => {
    const { snapshot } = await compileWikitext("{{A}}{{B}}", {
      templates: { "Template:A": "{{Missing}}", "Template:B": "y" },
      parser: parserThrowingOn("{{Missing}}y"),
    });
    const value = serializeWikitextSnapshot(snapshot);
    const [missing, fallback] = restoreWikitextSnapshot(value).diagnostics;
    expect(missing).toMatchObject({ code: "TEMPLATE_NOT_FOUND", invocationId: expect.any(String) });
    expect(fallback).toMatchObject({
      code: "FINAL_PARSE_FALLBACK",
      location: { end: 12 },
      related: [{ location: { sourceId: snapshot.activeSourceId, start: 0, end: 10 } }],
    });
    expect(fallback!.location!.sourceId).not.toBe(snapshot.activeSourceId);
    const related = fallback!.related![0]!;
    for (const change of [
      { location: { ...missing!.location, sourceId: "absent" } },
      { location: { ...missing!.location, end: 12 } },
      { related: [{ ...related, location: { ...related.location, end: 11 } }] },
      { related: [{ ...related, stage: "unknown" }] },
      { invocationId: "absent" },
      { templateTitle: 1 },
      { rule: false },
      { count: -1 },
    ]) {
      expect(restoreError({ ...value, diagnostics: [{ ...missing, ...change }] }).code).toBe(
        "INVALID_DOCUMENT",
      );
    }
  });

  it("compares the source limit with active text after newline normalization", () => {
    const value = serializeWikitextSnapshot(parseWikitext("x\r\ny", { maxSourceLength: 3 }));
    expect(restoreWikitextSnapshot(value).source).toBe("x\ny");
    const limits = { ...value.meta.limits, maxSourceLength: 2 };
    expect(restoreError({ ...value, meta: { ...value.meta, limits } }).code).toBe(
      "INVALID_DOCUMENT",
    );
  });

  it("rejects syntax schema 2 and inconsistent syntax metadata", () => {
    const retained = serializeWikitextSnapshot(parse("text"));
    const omitted = serializeWikitextSnapshot(parseWikitext("text"));
    const oldMeta = { ...retained.meta, syntaxSchemaVersion: 2 };
    const unexpectedMeta = { ...omitted.meta, syntaxSchemaVersion: SYNTAX_SCHEMA_VERSION };
    for (const value of [
      { ...retained, syntaxSchemaVersion: 2, meta: oldMeta },
      { ...retained, syntaxSchemaVersion: 2 },
      { ...retained, meta: oldMeta },
      { ...retained, meta: { ...retained.meta, retainSyntax: false } },
      { ...omitted, meta: { ...omitted.meta, retainSyntax: true } },
      { ...omitted, meta: unexpectedMeta },
      { ...omitted, syntaxSchemaVersion: SYNTAX_SCHEMA_VERSION, meta: unexpectedMeta },
    ]) {
      expect(restoreError(value).code).toBe("INVALID_DOCUMENT");
    }
  });

  it("rejects documents with a wrong schema or shape", () => {
    const serialized = serializeWikitextSnapshot(parseWikitext("text"));
    const withSyntax = serializeWikitextSnapshot(parse("text"));
    const invalidValues: unknown[] = [
      null,
      { ...serialized, astSchemaVersion: AST_SCHEMA_VERSION + 1 },
      { ...serialized, source: 1 },
      { ...serialized, ast: { type: "paragraph", id: "0", children: [] } },
      { ...serialized, meta: { ...serialized.meta, astSchemaVersion: 0 } },
      { ...serialized, meta: { ...serialized.meta, limits: undefined } },
      { ...serialized, diagnostics: "nope" },
      {
        ...serialized,
        diagnostics: [{ code: "X", stage: "nowhere", severity: "warning", message: "m" }],
      },
      { ...withSyntax, syntaxSchemaVersion: SYNTAX_SCHEMA_VERSION + 1 },
      { ...withSyntax, syntax: { type: "root", id: "0", range: [0, 0], children: [] } },
      {
        ...withSyntax,
        syntax: { ...(withSyntax.syntax as object), range: [-1, 0] },
      },
      { ...withSyntax, syntax: undefined },
    ];
    for (const value of invalidValues) {
      expect(restoreError(value).code).toBe("INVALID_DOCUMENT");
    }
  });

  it("rejects invalid origins and cyclic or duplicate semantic nodes", () => {
    const serialized = serializeWikitextSnapshot(parse("abc"));
    const root = serialized.ast;
    const circular = { ...root, children: [] as unknown[] };
    circular.children.push(circular);
    for (const ast of [
      circular,
      { ...root, children: [...root.children, ...root.children] },
      { ...root, origin: null },
      { ...root, capitalLinks: "false" },
      { ...root, origin: { sourceId: serialized.activeSourceId, start: 0, end: 1, syntaxId: 1 } },
    ]) {
      expect(restoreError({ ...serialized, ast }).code).toBe("INVALID_DOCUMENT");
    }
  });

  it("checks parser metadata and the recorded semantic budget on restore", () => {
    const value = serializeWikitextSnapshot(
      parseWikitext("x", { maxSemanticNodes: 3, maxDepth: 2 }),
    );
    expect(restoreWikitextSnapshot(value).ast).toEqual(value.ast);
    for (const change of [
      { parser: 1 },
      { parserVersion: null },
      { pageName: 1 },
      { sourceNormalized: "true" },
      { originalLength: -1 },
      { originalLength: 1.5 },
      { limits: { ...value.meta.limits, maxSemanticNodes: 2 } },
      { limits: { ...value.meta.limits, maxDepth: 1 } },
    ]) {
      expect(restoreError({ ...value, meta: { ...value.meta, ...change } }).code).toBe(
        "INVALID_DOCUMENT",
      );
    }
  });

  it("checks syntax positions, containment, node IDs, and attribute shapes when restoring", () => {
    const serialized = serializeWikitextSnapshot(parse("a\n[[B|label]]"));
    const syntax = serialized.syntax!;
    const [text, link] = syntax.children;
    for (const bad of [
      { ...link, id: text!.id },
      { ...link, children: [text] },
      { ...link, props: { number: NaN } },
      { ...link, attributes: [{ name: "a", value: 42, range: link!.range }] },
      { ...link, position: { ...link!.position, start: { ...link!.position.start, line: 1 } } },
      { ...link, children: undefined },
      { ...link, attributes: undefined },
      { ...text, id: "other" },
    ]) {
      expect(
        restoreError({ ...serialized, syntax: { ...syntax, children: [text, bad] } }).code,
      ).toBe("INVALID_DOCUMENT");
    }
  });

  it.each([
    ["template-name", "{{Box{{A}}x{{B}}}}"],
    ["link-target", "[[Page{{A}}x{{B}}]]"],
  ])("validates nameParts on %s when restoring", (type, source) => {
    const serialized = serializeWikitextSnapshot(parse(source));
    const syntax = serialized.syntax!;
    const parent = syntax.children[0]!;
    const [field, ...siblings] = parent.children;
    expect(field!.type).toBe(type);
    expect(field!.nameParts).toBeDefined();
    expect(restoreWikitextSnapshot(serialized).syntax).toEqual(syntax);
    const [start, end] = field!.range;
    for (const nameParts of [
      "invalid",
      [false],
      [[start - 1, end]],
      [[start, end + 1]],
      [[start, end - 0.5]],
      [[end, start]],
      [[end - 1, end], "x", [start, start + 1]],
      [
        [start, end],
        [end - 1, end],
      ],
    ]) {
      const badParent = { ...parent, children: [{ ...field, nameParts }, ...siblings] };
      const value = { ...serialized, syntax: { ...syntax, children: [badParent] } };
      expect(restoreError(value).code).toBe("INVALID_DOCUMENT");
    }
    const misplaced = { ...syntax, children: [{ ...parent, nameParts: [] }] };
    expect(restoreError({ ...serialized, syntax: misplaced }).code).toBe("INVALID_DOCUMENT");
  });

  it("detaches nested syntax and dynamic name ranges while preserving child order", () => {
    const document = parse("{{Box{{Kind}}|{{Key}}=v}} [[Page{{Suffix}}]]");
    const original = document.syntax!;
    const copy = serializeWikitextSnapshot(document).syntax!;
    expect(copy).toEqual(original);
    const field = original.children[0]!.children[0]!;
    const cloned = copy.children[0]!.children[0]!;
    expect(cloned).not.toBe(field);
    expect(cloned.children).not.toBe(field.children);
    expect(cloned.position.start).not.toBe(field.position.start);
    expect(cloned.nameParts).not.toBe(field.nameParts);
    expect(cloned.nameParts![1]).not.toBe(field.nameParts![1]);
  });

  it.each(["shared", "cyclic"])("rejects %s syntax nodes during serialization", (kind) => {
    const document = parse("x", { maxSyntaxNodes: 8 });
    const root = document.syntax!;
    const syntax = { ...root, children: [...root.children] };
    syntax.children.push(kind === "cyclic" ? syntax : syntax.children[0]!);
    expect(() => serializeWikitextSnapshot({ ...document, syntax })).toThrow(
      expect.objectContaining({ code: "INVALID_DOCUMENT" }),
    );
  });

  it("returns a detached copy from serialize", () => {
    const document = parse("text");
    const originalLength = document.ast.children.length;
    const serialized = serializeWikitextSnapshot(document);
    (serialized.ast as unknown as { children: unknown[] }).children.push({
      type: "text",
      id: "0.1",
      value: "mutated",
    });
    expect(document.ast.children).toHaveLength(originalLength);
    expect(JSON.stringify(document.ast)).not.toContain("mutated");
  });
});
