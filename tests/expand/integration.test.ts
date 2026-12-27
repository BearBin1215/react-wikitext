import { describe, expect, it } from "vitest";
import { compileWikitext, templateProvider } from "../helpers/expand";
import { prepareWikitext } from "react-wikitext/hast";
import {
  flattenNodes,
  getSourceText,
  getSpanText,
  isNodeType,
  mapSourceSpan,
} from "react-wikitext/query";

describe("expanded pipeline", () => {
  it("uses expanded HTML boundary lines while preserving argument origins", async () => {
    const result = await compileWikitext("{{Box|first|second|last}}", {
      templates: { "Template:Box": "<div>{{{1}}}\n{{{2}}}\n{{{3}}}</div>" },
    });
    const snapshot = result.snapshot;
    const container = snapshot.ast.children[0];
    if (container?.type !== "htmlElement") {
      throw new Error("expected an HTML container");
    }
    expect(container.children.map((node) => node.type)).toEqual(["text", "paragraph", "text"]);
    const paragraph = container.children[1]!;
    expect(getSourceText(snapshot, paragraph)).toBe("second");
    const mapped = mapSourceSpan(snapshot.graph, paragraph.origin!);
    expect(mapped.coverage).toBe("complete");
    expect(mapped.matches.map((match) => getSpanText(snapshot.graph, match.to))).toEqual([
      "second",
    ]);
  });

  it("re-parses expanded output into semantic structure", async () => {
    const result = await compileWikitext("{{Box}}", {
      templates: { "Template:Box": "== Head ==\n[[A|label]]" },
    });
    expect(result.snapshot.ast.children.some((node) => node.type === "heading")).toBe(true);
    const link = flattenNodes(result.snapshot.ast).find((node) => isNodeType(node, "link"));
    expect(link).toMatchObject({ target: "A" });
  });

  it("keeps sanitization and diagnostic propagation in the existing pipeline", async () => {
    const result = await compileWikitext("{{Unsafe}}{{Missing}}", {
      templates: {
        "Template:Unsafe": '<script>alert(1)</script><a href="javascript:x">bad</a>',
      },
    });
    const prepared = prepareWikitext(result.snapshot);
    const elements: Array<{ tagName: string; properties: Record<string, unknown> }> = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") {
        return;
      }
      const candidate = node as {
        tagName?: string;
        properties?: Record<string, unknown>;
        children?: unknown[];
      };
      if (typeof candidate.tagName === "string") {
        elements.push({ tagName: candidate.tagName, properties: candidate.properties ?? {} });
      }
      for (const child of candidate.children ?? []) {
        walk(child);
      }
    };
    walk(prepared.hast);
    expect(elements.some((element) => element.tagName === "script")).toBe(false);
    expect(
      elements.some((element) => String(element.properties.href ?? "").startsWith("javascript:")),
    ).toBe(false);
    expect(prepared.diagnostics.some((item) => item.code === "TEMPLATE_NOT_FOUND")).toBe(true);
    expect(prepared.diagnostics.find((item) => item.code === "TEMPLATE_NOT_FOUND")?.stage).toBe(
      "expand",
    );
  });

  it("prepares documents with or without retained syntax", async () => {
    const plain = await compileWikitext("{{Box}}", { templates: { "Template:Box": "text" } });
    expect(plain.snapshot.meta.retainSyntax).toBe(false);
    const plainPrepared = prepareWikitext(plain.snapshot);
    const retained = await compileWikitext("{{Box}}", {
      templates: { "Template:Box": "text" },
      retainSyntax: true,
    });
    expect(retained.snapshot.meta.retainSyntax).toBe(true);
    const retainedPrepared = prepareWikitext(retained.snapshot);
    expect(JSON.stringify(retainedPrepared.hast)).toBe(JSON.stringify(plainPrepared.hast));
  });

  it("does not run the resolver again during preparation", async () => {
    const requests: string[] = [];
    const result = await compileWikitext("{{Box}}", {
      provider: templateProvider((title) => {
        requests.push(title);
        return { title, source: "text" };
      }),
    });
    prepareWikitext(result.snapshot);
    expect(requests).toEqual(["Template:Box"]);
  });
});
