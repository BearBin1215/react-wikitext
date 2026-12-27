import { describe, expect, it } from "vitest";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { createWikiparser } from "react-wikitext/parse";
import {
  flattenNodes,
  getSourceText,
  getSpanText,
  mapSourceSpan,
  toPlainText,
} from "react-wikitext/query";
import { compileWikitext } from "../helpers/expand";
import { expectSyntaxRanges, syntaxNodes } from "../helpers/syntax";

const parser = createWikiparser({ config: createMediaWikiConfig({ linkTrail: "s" }) });

describe("internal links across a heading boundary", () => {
  it("rebuilds the shared target and formatting from disjoint source ranges", () => {
    const source = "== [[A<!--a\nb-->__NOTOC__B%20C#Top|''x ==<!--tail-->\ny'']]s!";
    const parsed = parser.parse(source);
    const program = parser.compile(source);
    const syntax = syntaxNodes(program.syntax);
    expectSyntaxRanges(source, syntax);
    expect(parser.build(structuredClone(program))).toEqual(parsed.ast);

    const nodes = flattenNodes(parsed.ast);
    const links = nodes.filter((node) => node.type === "link");
    const target = { target: "AB%20C#Top", page: "AB%20C", fragment: "Top" };
    expect(links).toMatchObject([
      { ...target, children: [{ type: "emphasis" }] },
      { ...target, children: [{ type: "emphasis" }, { type: "text", value: "s" }] },
    ]);
    expect(links.map((link) => getSourceText(parsed, link))).toEqual([
      "[[A<!--a\nb-->__NOTOC__B%20C#Top|''x",
      "y'']]s",
    ]);
    for (const { origin } of links) {
      const part = syntax.find((node) => node.id === origin!.syntaxId);
      expect(part?.range).toEqual([origin!.start, origin!.end]);
    }
    expect(nodes.filter((node) => node.type === "behaviorSwitch")).toMatchObject([
      { name: "notoc" },
    ]);
  });

  it.each([
    ["", "y"],
    ["x", ""],
    ["x", " y"],
    ["x", "* y"],
  ])("keeps labels %j and %j without inferring a page label or block marker", (first, second) => {
    const { ast } = parser.parse(`== [[A|${first} ==\n${second}]]`);
    expect(ast.children.map((node) => node.type)).toEqual(["heading", "paragraph"]);
    const links = flattenNodes(ast).filter((node) => node.type === "link");
    expect(links.map(toPlainText)).toEqual([first, second]);
  });

  it.each([
    ["== [[A ==\nB]]", ["[[A", "B]]"], []],
    ["== [[A%26unknown%3B|x ==\ny]]", ["[[A%26unknown%3B|x", "y]]"], []],
    ["== [[A|x ==\nend", ["[[A|x", "end"], []],
    ["== [[A|x ==\ny [[B|b]] z]]", ["[[A|x", "y b z]]"], ["B"]],
  ] as const)(
    "preserves the normal heading when the outer link is invalid in %j",
    (source, text, targets) => {
      const { ast } = parser.parse(source);
      expect(ast.children[0]?.type).toBe("heading");
      expect(ast.children[0]?.data?.wikitextUnsectioned).toBeUndefined();
      expect(ast.children.map(toPlainText)).toEqual(text);
      expect(
        flattenNodes(ast)
          .filter((node) => node.type === "link")
          .map((link) => link.target),
      ).toEqual(targets);
    },
  );

  it("joins two template outputs while keeping both argument origins", async () => {
    const { snapshot } = await compileWikitext("{{Start|left}}\n{{End|right}}", {
      parser,
      templates: { "Template:Start": "== [[Target|{{{1}}} ==", "Template:End": "{{{1}}}]]" },
    });
    expect(snapshot.source).toBe("== [[Target|left ==\nright]]");
    const links = flattenNodes(snapshot.ast).filter((node) => node.type === "link");
    expect(links.map((node) => node.target)).toEqual(["Target", "Target"]);
    expect(
      links.map((link) => {
        const mapped = mapSourceSpan(snapshot.graph, link.children[0]!.origin!);
        return mapped.matches.map((match) => getSpanText(snapshot.graph, match.to));
      }),
    ).toEqual([["left"], ["right"]]);
  });
});
