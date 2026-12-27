import { describe, expect, it } from "vitest";
import { normalizeConfig } from "@/site/config";
import { scanCalls } from "@/parser/scanner/scan";
import { createWikiparser } from "react-wikitext/parse";
import { compileWikitext } from "../helpers/expand";

const config = normalizeConfig();

describe("call preprocessing", () => {
  it("leaves ordinary markup in the source and counts only the root", () => {
    const source = "== Heading ==\n* [[A|label]] [https://e] <span>''x''</span>\n".repeat(500);
    const limits = { maxSyntaxNodes: 1, maxDepth: 1 };
    for (const input of ["", source]) {
      const root = scanCalls(config, { source: input, limits });
      expect(root.children).toEqual([]);
      expect(root.range).toEqual([0, input.length]);
      expect(root).not.toHaveProperty("position");
    }
  });

  it("preserves zero-width fields and enforces exact call node and depth limits", () => {
    const source = "{{T||=}}";
    const scan = (maxSyntaxNodes: number, maxDepth: number) =>
      scanCalls(config, { source, limits: { maxSyntaxNodes, maxDepth } });
    const call = scan(9, 3).children[0]!;
    expect(call.children).toMatchObject([
      { type: "template-name", range: [2, 3], children: [] },
      {
        type: "parameter",
        props: { anon: true },
        children: [
          { type: "parameter-key", range: [4, 4], children: [] },
          { type: "parameter-value", range: [4, 4], children: [] },
        ],
      },
      {
        type: "parameter",
        props: { anon: false },
        children: [
          { type: "parameter-key", range: [5, 5], children: [] },
          { type: "parameter-value", range: [6, 6], children: [] },
        ],
      },
    ]);
    for (const run of [() => scan(8, 3), () => scan(9, 2)]) {
      expect(run).toThrow(expect.objectContaining({ code: "SOURCE_TOO_COMPLEX" }));
    }
  });

  it.each([
    ["#REDIRECT [[A|{{lc:X}}]]", "#REDIRECT [[A|x]]"],
    ["[[A|{{#if:x|y]]|{{Unused}}}}z]]", "[[A|y]]z]]"],
    ["{{#if:|[[A|{{bad]]|{{Unused}}}}]]|OK}}", "OK"],
    ["{{#if:x|[[A|{{bad]]|{{lc:NEW}}}}", "{{#if:x|[[A|{{bad]]|new}}"],
    [
      '<span id="{{lc:A}}"><ref name="{{Unused}}">{{uc:b}}</ref></span>',
      '<span id="a"><ref name="{{Unused}}">B</ref></span>',
    ],
    [
      "<references>[[A|{{Unused}}]][https://e {{Unused}}]{{lc:X}}<ref>{{uc:y}}</ref></references>",
      "<references>[[A|{{Unused}}]][https://e {{Unused}}]x<ref>Y</ref></references>",
    ],
    ["{{#ifeq:<nowiki/>|<nowiki/>|{{Unused}}|<pre>{{Unused}}</pre>}}", "<pre>{{Unused}}</pre>"],
  ])(
    "agrees with a full syntax adapter on expansion and call locations in %s",
    async (source, expected) => {
      const parser = createWikiparser();
      const [light, full] = await Promise.all([
        compileWikitext(source, { parser }),
        compileWikitext(source, { parser: { ...parser, compile: parser.compile.bind(parser) } }),
      ]);
      expect(light.status).toBe("complete");
      expect(light.stats.providerRequests).toBe(0);
      expect(light.snapshot.source).toBe(expected);
      expect(light.snapshot).toEqual(full.snapshot);
    },
  );
});
