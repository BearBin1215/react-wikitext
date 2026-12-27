import { describe, expect, it } from "vitest";
import { flattenNodes, getSourceText, type WikitextExtension } from "react-wikitext/ast";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { parse } from "../helpers/parse";
import { syntaxNodes } from "../helpers/syntax";

function extension(source: string): WikitextExtension {
  const node = flattenNodes(parse(source).ast).find((item) => item.type === "extension");
  expect(node?.type).toBe("extension");
  return node as WikitextExtension;
}

describe("extension identity", () => {
  it("keeps unsupported tags with their name, attributes, source and block state", () => {
    const node = extension('<poem class="verse">line 1\nline 2</poem>');
    expect(node).toMatchObject({
      name: "poem",
      block: true,
      selfClosing: false,
      raw: "line 1\nline 2",
    });
    expect(node.attributes).toEqual([expect.objectContaining({ name: "class", value: "verse" })]);
  });

  it("treats a standalone unsupported tag as a block-level node", () => {
    const nodes = flattenNodes(parse("intro\n<references/>\n").ast);
    expect(nodes.map((node) => node.type)).toEqual(["root", "paragraph", "text", "extension"]);
    expect(nodes[3]).toMatchObject({
      type: "extension",
      name: "references",
      block: true,
      selfClosing: true,
      raw: "",
    });
  });

  it("keeps unsupported tags inline when they share a line", () => {
    expect(extension("before <templatedata>x</templatedata> after").block).toBe(false);
  });

  it("keeps poem block-level when it shares a line with text", () => {
    expect(extension("before <poem>x</poem> after").block).toBe(true);
  });

  it("keeps only the final poem heading and its syntax range before a trailing newline", () => {
    const title = "== [[A|H]] == <!--hidden\nline-->";
    const parsed = parse("<poem>== text ==\n<!--lead-->" + title + "\n</poem>");
    const syntax = syntaxNodes(parsed.syntax!).filter((node) => node.type === "heading");
    expect(syntax).toHaveLength(1);
    const headings = flattenNodes(parsed.ast).filter((node) => node.type === "heading");
    expect(headings).toMatchObject([
      { level: 2, origin: { syntaxId: syntax[0]!.id }, children: [{ type: "link", target: "A" }] },
    ]);
    expect(getSourceText(parsed, headings[0]!)).toBe(title);
  });

  it("keeps the heading markers visible on a nonterminal poem line or with headings disabled", () => {
    const config = createMediaWikiConfig({ excludes: ["heading"] });
    for (const parsed of [
      parse("<poem>== H ==\n\n</poem>"),
      parse("<poem>== H ==</poem>", { config }),
    ]) {
      expect(flattenNodes(parsed.ast)).toContainEqual(
        expect.objectContaining({ type: "text", value: "== H ==" }),
      );
    }
  });

  it("keeps dedicated inline tags inline even on their own line", () => {
    expect(extension("<nowiki>x</nowiki>").block).toBe(false);
    expect(extension("<math>x</math>").block).toBe(false);
  });
});
