import { describe, expect, it } from "vitest";
import { createMediaWikiConfig, MEDIAWIKI_CONFIG, type ParserConfig } from "react-wikitext/configs";
import { MINIMUM_CONFIG } from "../helpers/configs";
import { normalizeConfig } from "@/site/config";
import { createWikiparser } from "react-wikitext/parse";
import { parseError } from "../helpers/syntax";

describe("normalizeConfig", () => {
  it("defaults to the MediaWiki config", () => {
    const config = normalizeConfig();
    expect(config.ext).toEqual(MEDIAWIKI_CONFIG.ext);
    expect(config.img).toEqual(MEDIAWIKI_CONFIG.img);
    expect(config.excludes).toEqual([]);
  });

  it("deep-clones the config so parser mutations do not leak", () => {
    const config = normalizeConfig();
    expect(config.html).not.toBe(MEDIAWIKI_CONFIG.html);
    expect(config.doubleUnderscore).not.toBe(MEDIAWIKI_CONFIG.doubleUnderscore);
    expect(config.doubleUnderscore[0]).not.toBe(MEDIAWIKI_CONFIG.doubleUnderscore[0]);
  });

  it("adds excludes to the minimum config without mutating the input", () => {
    const input = structuredClone(MINIMUM_CONFIG) as ParserConfig;
    delete input.excludes;
    const config = normalizeConfig(input);
    expect(config.excludes).toEqual([]);
    expect(input.excludes).toBeUndefined();
  });

  it("keeps a caller-provided excludes array", () => {
    const input = structuredClone(MINIMUM_CONFIG) as ParserConfig;
    input.excludes = ["heading"];
    expect(normalizeConfig(input).excludes).toEqual(["heading"]);
  });

  it("preserves optional site settings and snapshots their nested pairs", () => {
    const settings = {
      capitalLinks: false,
      contentLanguage: "zh-Hans",
      subpageNamespaces: [2, 3],
      linkTrail: "s",
      articlePath: "/wiki/$1",
      server: "https://example.org",
      conversionTable: [["書", "书"]],
      redirects: [["Alias", "Target"]],
    } satisfies Partial<ParserConfig>;
    const config = createMediaWikiConfig(settings);
    expect(config).toMatchObject(settings);
    expect(config.subpageNamespaces).not.toBe(settings.subpageNamespaces);
    expect(config.conversionTable?.[0]).not.toBe(settings.conversionTable[0]);
    expect(config.redirects?.[0]).not.toBe(settings.redirects[0]);
  });

  it("expands doubleUnderscore maps into parser arrays", () => {
    const config = normalizeConfig();
    expect(config.doubleUnderscore[0]).toContain("toc");
    expect(config.doubleUnderscore[0]).toContain("notoc");
    expect(config.doubleUnderscore[1].length).toBeGreaterThan(0);
  });

  it("rejects a non-object config", () => {
    expect(parseError(() => normalizeConfig([] as never)).code).toBe("INVALID_CONFIG");
  });

  const sparseList: string[] = [];
  sparseList.length = 1;
  it.each([
    ["html", { html: [[]] }],
    ["html", { html: [[], null, []] }],
    ["parserFunction", { parserFunction: [] }],
    ["parserFunction", { parserFunction: [null, {}, [], []] }],
    ["parserFunction", { parserFunction: [{}, {}, null, []] }],
    ["parserFunction", { parserFunction: [{ uc: 1 }, {}, [], []] }],
    ["parserFunction", { parserFunction: [{}, { PAGENAME: false }, [], []] }],
    ["doubleUnderscore", { doubleUnderscore: [[]] }],
    ["doubleUnderscore", { doubleUnderscore: [null, [], {}, {}] }],
    ["doubleUnderscore", { doubleUnderscore: [[], [], null, {}] }],
    ["doubleUnderscore", { doubleUnderscore: [["toc", 1], [], {}, {}] }],
    ["doubleUnderscore", { doubleUnderscore: [[], [], { toc: null }, {}] }],
    ["doubleUnderscore", { doubleUnderscore: [[], [], {}, { INDEX: 0 }] }],
    ["namespaces", { namespaces: [] }],
    ["namespaces", { namespaces: { 6: 12 } }],
    ["namespaces", { namespaces: { invalid: "Test" } }],
    ["nsid", { nsid: null }],
    ["nsid", { nsid: { file: "6" } }],
    ["nsid", { nsid: { file: Number.NaN } }],
    ["ext", { ext: null }],
    ["ext", { ext: [null] }],
    ["img", { img: [] }],
    ["img", { img: { thumb: false } }],
    ["img", { img: new Map() }],
    ["protocol", { protocol: ["https://"] }],
    ["redirection", { redirection: sparseList }],
    ["variable", { variable: [null] }],
    ["functionHook", { functionHook: [true] }],
    ["variants", { variants: undefined }],
    ["interwiki", { interwiki: [123] }],
    ["excludes", { excludes: null }],
    ["excludes", { excludes: [false] }],
    ["capitalLinks", { capitalLinks: "false" }],
    ["contentLanguage", { contentLanguage: "" }],
    ["contentLanguage", { contentLanguage: "tr_TR" }],
    ["subpageNamespaces", { subpageNamespaces: [1.5] }],
    ["subpageNamespaces", { subpageNamespaces: sparseList }],
    ["subpageNamespaces", { subpageNamespaces: 2 }],
    ["linkTrail", { linkTrail: "[a-z]+" }],
    ["linkTrail", { linkTrail: null }],
    ["articlePath", { articlePath: false }],
    ["server", { server: null }],
    ["conversionTable", { conversionTable: { a: "b" } }],
    ["conversionTable", { conversionTable: [["a"]] }],
    ["conversionTable", { conversionTable: [[1, "b"]] }],
    ["redirects", { redirects: sparseList }],
    ["redirects", { redirects: ["ab"] }],
    ["redirects", { redirects: [["a", "b", "c"]] }],
    [
      "redirects",
      {
        redirects: [
          ["a", "b"],
          ["c", null],
        ],
      },
    ],
  ])("rejects a malformed %s", (field, override) => {
    const config = { ...MINIMUM_CONFIG, ...override } as never;
    expect(parseError(() => createWikiparser({ config }))).toMatchObject({
      code: "INVALID_CONFIG",
      message: expect.stringContaining(field),
    });
  });

  it("validates the merged configuration and keeps explicit empty tables", () => {
    expect(parseError(() => createMediaWikiConfig({ img: { thumb: true } } as never)).code).toBe(
      "INVALID_CONFIG",
    );
    const empty = { ext: [], excludes: [], variants: [], conversionTable: [], redirects: [] };
    expect(createMediaWikiConfig(empty)).toMatchObject(empty);
  });
});

describe("effective parser configuration", () => {
  it("does not re-enable absent or disabled functions", () => {
    for (const config of [
      MINIMUM_CONFIG,
      createMediaWikiConfig({ functionHook: [] }),
      createMediaWikiConfig({ parserFunction: [{}, {}, [], []] }),
    ]) {
      const syntax = createWikiparser({ config }).compile("{{#uc:abc}}").syntax;
      expect(syntax.children[0]).toMatchObject({ type: "text", props: { data: "{{#uc:abc}}" } });
    }
  });

  it("uses the effective alias table for the parser key and snapshots it at creation", () => {
    const config = createMediaWikiConfig();
    const automatic = createWikiparser({ config });
    expect(config.parserFunction[0]["#uc"]).toBeUndefined();
    config.parserFunction[0]["#uc"] = "uc";
    expect(createWikiparser({ config }).key).toBe(automatic.key);
    config.parserFunction[0]["#uc"] = "lc";
    const explicit = createWikiparser({ config });
    expect(explicit.key).not.toBe(automatic.key);
    expect(automatic.compile("{{#uc:a}}").syntax.children[0]?.props.name).toBe("uc");
    expect(explicit.compile("{{#uc:a}}").syntax.children[0]?.props.name).toBe("lc");
    expect(explicit.compile("{{#UC:a}}").syntax.children[0]?.props.name).toBe("lc");
  });

  it("preserves case-sensitive aliases without adding case-insensitive alternatives", () => {
    const config = createMediaWikiConfig({
      parserFunction: [{ uc: "uc" }, { "#uc": "lc", padleft: "padleft" }, [], []],
    });
    const parser = createWikiparser({ config });
    expect(parser.compile("{{#uc:a}}").syntax.children[0]?.props.name).toBe("lc");
    expect(parser.compile("{{#UC:a}}").syntax.children[0]?.type).toBe("text");
    expect(parser.compile("{{#padleft:a}}").syntax.children[0]?.props.name).toBe("padleft");
    expect(parser.compile("{{#PADLEFT:a}}").syntax.children[0]?.type).toBe("text");
  });
});
