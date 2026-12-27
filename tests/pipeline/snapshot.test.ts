import type { Root } from "hast";
import { describe, expect, it } from "vitest";
import {
  prepareWikitext,
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
  WikitextError,
  WikitextPrepareError,
} from "react-wikitext/hast";
import {
  findNodeById,
  flattenNodes,
  RENDER_SCHEMA_VERSION,
  type WikitextNode,
  type WikitextRoot,
} from "react-wikitext/ast";
import { PREPARE_MAX_DEPTH } from "@/core/limits";
import { hastNodeCount, RENDER_HAST_BUDGET } from "@/hast/budget";
import { parseWikitext } from "react-wikitext/parse";
import { compileWikitext, parserThrowingOn } from "../helpers/expand";
import { prepare } from "../helpers/parse";
import { countFillers, sparseTableSource } from "../helpers/sparseTables";

function invalidDocument(run: () => unknown): WikitextError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(WikitextError);
    return error as WikitextError;
  }
  throw new Error("Expected an INVALID_DOCUMENT error.");
}

function snapshot(source: string) {
  return serializeWikitextRenderSnapshot(prepare(source)) as unknown as Record<string, unknown>;
}

function modifyFirstFiller() {
  return (tree: Root) => {
    const visit = (node: unknown): boolean => {
      if (!node || typeof node !== "object") {
        return false;
      }
      const element = node as {
        tagName?: string;
        properties?: { className?: unknown };
        children?: unknown[];
      };
      const className = element.properties?.className;
      if (
        element.tagName === "td" &&
        Array.isArray(className) &&
        className.includes("wikitext-table__cell--filler")
      ) {
        element.children?.push({ type: "text", value: "kept by plugin" });
        return true;
      }
      return (element.children ?? []).some((child) => visit(child));
    };
    visit(tree);
  };
}

function fillBeyondBudget() {
  return (tree: Root) => {
    for (let index = 0; index <= RENDER_HAST_BUDGET.maxNodes; index++) {
      tree.children.push({ type: "element", tagName: "span", properties: {}, children: [] });
    }
  };
}

describe("render snapshot roundtrip", () => {
  const source = [
    "== Head ==",
    "Text with [[Link]] and a {{Template}}.",
    "",
    '{| class="wikitable"',
    "| a || b",
    "|}",
    "",
    "A footnote<ref>note</ref>.",
    "",
    "== Second ==",
    "Tail.",
  ].join("\n");

  it("serializes and restores the same HAST and headings", () => {
    const prepared = prepare(source);
    const serialized = serializeWikitextRenderSnapshot(prepared);
    const restored = restoreWikitextRenderSnapshot(
      JSON.parse(JSON.stringify(serialized)) as unknown,
    );
    expect(restored.hast).toEqual(JSON.parse(JSON.stringify(prepared.hast)) as unknown);
    expect(restored.headings).toEqual(prepared.headings);
    expect(restored.meta).toEqual(JSON.parse(JSON.stringify(prepared.meta)) as unknown);
    expect(restored.diagnostics).toHaveLength(prepared.diagnostics.length);
  });

  it("clones deep semantic and HAST trees without losing shared plugin data", () => {
    const nestedHtml = "<span>".repeat(900) + "x" + "</span>".repeat(900);
    const parsed = parseWikitext(nestedHtml);
    const first = parsed.ast.children[0]!;
    const references = new Map([["first", first]]);
    const ast = { ...parsed.ast, data: { references } };
    const prepared = prepareWikitext({ ...parsed, ast });
    const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
    for (const result of [prepared, restored]) {
      const copy = result.ast.data!.references as typeof references;
      expect(copy).not.toBe(references);
      expect(copy.get("first")).toBe(result.ast.children[0]);
      expect(result.ast.children[0]).not.toBe(first);
    }
    expect(restored.ast.data!.references).not.toBe(prepared.ast.data!.references);
    expect(restored.hast.children[0]).not.toBe(prepared.hast.children[0]);
    expect(JSON.stringify(restored.hast)).toBe(JSON.stringify(prepared.hast));
  });

  it("keeps the fixed preparation budget separate from the original parse limits", () => {
    const parsed = parseWikitext("x", { maxSemanticNodes: 3, maxDepth: 2 });
    const prepared = prepareWikitext(parsed, {
      wikitextPlugins: [
        () => (tree: WikitextRoot) => ({
          ...tree,
          children: [...tree.children, { type: "text", id: "extra", value: "y" }],
        }),
      ],
    });
    const serialized = serializeWikitextRenderSnapshot(prepared);
    expect(restoreWikitextRenderSnapshot(serialized).ast).toEqual(prepared.ast);
    let node: WikitextNode = serialized.ast.children[0]!;
    for (let i = 0; i < PREPARE_MAX_DEPTH; i++) {
      node = { type: "strong", id: "nested-" + i, children: [node] };
    }
    const ast = { ...serialized.ast, children: [node] };
    expect(
      invalidDocument(() => restoreWikitextRenderSnapshot({ ...serialized, ast })).message,
    ).toContain("Semantic nesting depth");
  });

  it("restores path-based node ids without changing heading anchors", () => {
    const serialized = serializeWikitextRenderSnapshot(prepare("== H =="));
    const paths = ["0", "0.0", "0.0.0"];
    const ids = new Map(flattenNodes(serialized.ast).map((node, i) => [node.id, paths[i]!]));
    const json = JSON.stringify(serialized, (key, value: unknown) =>
      (key === "id" || key === "nodeId") && typeof value === "string"
        ? (ids.get(value) ?? value)
        : value,
    );
    const restored = restoreWikitextRenderSnapshot(JSON.parse(json));
    expect(restored.headings[0]).toMatchObject({ id: "H", nodeId: "0.0" });
    expect(findNodeById(restored.ast, "0.0")).toBe(restored.ast.children[0]);
  });

  it("rejects duplicate semantic ids, cycles, and invalid origins on restore", () => {
    const serialized = serializeWikitextRenderSnapshot(prepare("x"));
    const root = serialized.ast;
    const cyclic = { ...root, children: [] as unknown[] };
    cyclic.children.push(cyclic);
    for (const ast of [
      { ...root, children: [{ ...root.children[0], id: root.id }] },
      cyclic,
      { ...root, origin: { sourceId: serialized.activeSourceId, start: 0, end: 2 } },
    ]) {
      expect(
        invalidDocument(() => restoreWikitextRenderSnapshot({ ...serialized, ast })).code,
      ).toBe("INVALID_DOCUMENT");
    }
  });

  it("restores missing table row groups within the HAST budget", () => {
    const prepared = prepare("<table><tr><td>a</td></tr></table>");
    const serialized = serializeWikitextRenderSnapshot(prepared);
    const table = serialized.hast.children[0];
    const body = table?.type === "element" ? table.children[0] : undefined;
    if (table?.type !== "element" || body?.type !== "element" || body.tagName !== "tbody") {
      throw new Error("Expected a table with a row group");
    }
    table.children = body.children;

    expect(restoreWikitextRenderSnapshot(serialized).hast).toEqual(prepared.hast);

    const { maxNodes } = RENDER_HAST_BUDGET;
    const remaining = maxNodes - hastNodeCount(serialized.hast, maxNodes);
    for (let index = 0; index < remaining; index++) {
      serialized.hast.children.push({ type: "text", value: "x" });
    }
    expect(invalidDocument(() => restoreWikitextRenderSnapshot(serialized)).message).toContain(
      "HAST node count",
    );
  });

  it("rejects snapshots without a well-formed meta", () => {
    const value = snapshot("== Head ==");
    const withoutMeta = { ...value, meta: undefined };
    expect(invalidDocument(() => restoreWikitextRenderSnapshot(withoutMeta)).code).toBe(
      "INVALID_DOCUMENT",
    );
    const withoutPolicy = { ...value, meta: { ...(value.meta as object), policy: undefined } };
    const badLength = { ...value, meta: { ...(value.meta as object), originalLength: -1 } };
    expect(invalidDocument(() => restoreWikitextRenderSnapshot(badLength)).code).toBe(
      "INVALID_DOCUMENT",
    );
    expect(invalidDocument(() => restoreWikitextRenderSnapshot(withoutPolicy)).message).toContain(
      "policy",
    );
    const missingTagsField = {
      ...value,
      meta: {
        ...(value.meta as Record<string, unknown>),
        policy: {
          ...((value.meta as Record<string, unknown>).policy as object),
          extraTags: undefined,
        },
      },
    };
    expect(invalidDocument(() => restoreWikitextRenderSnapshot(missingTagsField)).code).toBe(
      "INVALID_DOCUMENT",
    );
  });

  it("checks the active length and cross-source diagnostics when restoring rendered fallbacks", async () => {
    const { snapshot: parsed } = await compileWikitext("{{A}}{{B}}", {
      templates: { "Template:A": "longer", "Template:B": "output" },
      parser: parserThrowingOn("longeroutput"),
    });
    const value = serializeWikitextRenderSnapshot(prepareWikitext(parsed));
    expect(restoreWikitextRenderSnapshot(value).diagnostics).toEqual(parsed.diagnostics);
    const fallback = parsed.diagnostics[0]!;
    const related = fallback.related![0]!;
    const limits = { ...value.meta.limits, maxSourceLength: value.source.length - 1 };
    for (const change of [
      { meta: { ...value.meta, limits } },
      { diagnostics: [{ ...fallback, location: { ...fallback.location, end: 13 } }] },
      { diagnostics: [{ ...fallback, related: [{ ...related, stage: false }] }] },
      {
        diagnostics: [
          {
            ...fallback,
            related: [{ ...related, location: { ...related.location, sourceId: "absent" } }],
          },
        ],
      },
    ]) {
      expect(
        invalidDocument(() => restoreWikitextRenderSnapshot({ ...value, ...change })).code,
      ).toBe("INVALID_DOCUMENT");
    }
  });

  it("rejects snapshots with malformed labels, headings or diagnostics", () => {
    const value = snapshot("== Head ==");
    const meta = value.meta as Record<string, unknown>;
    expect(
      invalidDocument(() =>
        restoreWikitextRenderSnapshot({
          ...value,
          meta: { ...meta, labels: { ...(meta.labels as object), toc: 1 } },
        }),
      ).code,
    ).toBe("INVALID_DOCUMENT");
    expect(
      invalidDocument(() =>
        restoreWikitextRenderSnapshot({
          ...value,
          meta: { ...meta, headingIdStrategy: "nope" },
        }),
      ).code,
    ).toBe("INVALID_DOCUMENT");
    expect(
      invalidDocument(() => restoreWikitextRenderSnapshot({ ...value, headings: [{ nodeId: 1 }] }))
        .code,
    ).toBe("INVALID_DOCUMENT");
    expect(
      invalidDocument(() =>
        restoreWikitextRenderSnapshot({
          ...value,
          diagnostics: [{ code: "X", stage: "nowhere", severity: "warning", message: "m" }],
        }),
      ).code,
    ).toBe("INVALID_DOCUMENT");
  });

  it("rejects tampered schema versions", () => {
    const value = snapshot("== Head ==");
    expect(
      invalidDocument(() =>
        restoreWikitextRenderSnapshot({
          ...value,
          renderSchemaVersion: RENDER_SCHEMA_VERSION + 1,
        }),
      ).code,
    ).toBe("INVALID_DOCUMENT");
  });
});

describe("prepare input validation", () => {
  it("rejects non-documents with INVALID_DOCUMENT", () => {
    expect(invalidDocument(() => prepareWikitext(undefined as never)).code).toBe(
      "INVALID_DOCUMENT",
    );
    expect(invalidDocument(() => prepareWikitext({} as never)).message).toContain("source");
  });

  it("rejects a document whose meta is missing", () => {
    const document = parseWikitext("a");
    const broken = { ...document, meta: undefined } as never;
    expect(invalidDocument(() => prepareWikitext(broken)).message).toContain("meta");
  });

  it("rejects a document whose AST is not a root", () => {
    const document = parseWikitext("a");
    const broken = { ...document, ast: { type: "text", id: "0" } } as never;
    expect(invalidDocument(() => prepareWikitext(broken)).code).toBe("INVALID_DOCUMENT");
  });

  it("rejects invalid prepare options before touching the document", () => {
    const document = parseWikitext("a");
    expect(
      invalidDocument(() =>
        prepareWikitext(document, { policy: { allowRelativeLinks: "yes" as never } }),
      ),
    ).toBeInstanceOf(WikitextPrepareError);
    expect(() => prepareWikitext(document, { headingIdStrategy: "nope" as never })).toThrowError(
      WikitextPrepareError,
    );
  });
});

describe("prepare HAST budget", () => {
  it(
    "omits excess fillers and locates warnings on reordered and generated tables",
    { tags: ["slow"] },
    () => {
      const prepared = prepareWikitext(parseWikitext(sparseTableSource()), {
        wikitextPlugins: [
          () => (tree: WikitextRoot) => {
            // oxlint-disable-next-line unicorn/no-array-reverse -- ES2022 尚无 toReversed，操作副本。
            const children = [...tree.children].reverse();
            const table = children[0]!;
            if (table.type !== "table") throw new Error("Expected a table");
            children.splice(1, 0, {
              type: "table",
              id: "",
              attributes: [],
              children: structuredClone(table.children),
            });
            return { ...tree, children };
          },
        ],
      });

      const fillerDiagnostics = prepared.diagnostics.filter(
        (item) => item.code === "TABLE_FILLER_BUDGET_EXCEEDED",
      );
      expect(fillerDiagnostics).toHaveLength(46);
      expect(fillerDiagnostics[1]).not.toHaveProperty("location");
      expect(fillerDiagnostics.map((item) => item.location)).toEqual(
        prepared.ast.children.map((table) => table.origin),
      );
      expect(countFillers(prepared.hast)).toBe(0);
      const restored = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
      expect(countFillers(restored.hast)).toBe(0);
      expect(restored.hast).toEqual(prepared.hast);
    },
  );

  it("keeps fillers for ordinary tables that stay within the budget", () => {
    const prepared = prepareWikitext(
      parseWikitext(['{| class="wikitable"', "! a !! b !! c", "|-", "| 1", "|}"].join("\n")),
    );
    expect(prepared.diagnostics.some((item) => item.code === "TABLE_FILLER_BUDGET_EXCEEDED")).toBe(
      false,
    );
    expect(countFillers(prepared.hast)).toBeGreaterThan(0);
  });

  it("keeps fillers that plugins modified", { tags: ["slow"] }, () => {
    const prepared = prepareWikitext(parseWikitext(sparseTableSource()), {
      rehypePlugins: [modifyFirstFiller],
    });
    expect(countFillers(prepared.hast)).toBe(1);
    expect(
      prepared.diagnostics.filter((item) => item.code === "TABLE_FILLER_BUDGET_EXCEEDED"),
    ).toHaveLength(45);
  });

  it("does not apply the fallback to HTML tables", { tags: ["slow"] }, () => {
    const header = `<tr>${Array.from({ length: 100 }, (_, index) => `<th>h${index}</th>`).join("")}</tr>`;
    const sparse = Array.from({ length: 10 }, () => "<tr><td>y</td></tr>").join("");
    const source = Array.from({ length: 45 }, () => `<table>${header}${sparse}</table>`).join(
      "\n\n",
    );
    expect(() => prepareWikitext(parseWikitext(source))).toThrowError(WikitextPrepareError);
  });

  it("still rejects non-filler nodes that exceed the render budget", () => {
    let error: unknown;
    try {
      prepareWikitext(parseWikitext("x"), { rehypePlugins: [fillBeyondBudget] });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(WikitextPrepareError);
    expect((error as WikitextPrepareError).stage).toBe("finalize");
    expect((error as WikitextPrepareError).message).toContain("HAST node count");
  });
});
