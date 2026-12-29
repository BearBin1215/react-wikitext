import { describe, expect, it } from "vitest";
import { MEDIAWIKI_CONFIG, createMediaWikiConfig } from "react-wikitext/configs";
import { createWikiparser, parseWikitext, WikitextParseError } from "react-wikitext/parse";
import { MINIMUM_CONFIG } from "../helpers/configs";
import { syntaxNodes } from "../helpers/syntax";

describe("default config", () => {
  it("enables ref, gallery, and file parsing by default", () => {
    const ref = parseWikitext('<ref name="r">note</ref>', { retainSyntax: true });
    expect(syntaxNodes(ref.syntax!).find((node) => node.type === "ext")?.props.name).toBe("ref");

    const gallery = parseWikitext("<gallery>File:A.png|Caption\nFile:B.png</gallery>", {
      retainSyntax: true,
    });
    expect(syntaxNodes(gallery.syntax!).some((node) => node.type === "gallery-image")).toBe(true);

    const file = parseWikitext("[[File:X.png|thumb|alt=Alt text|Caption]]", {
      retainSyntax: true,
    });
    expect(syntaxNodes(file.syntax!).some((node) => node.type === "image-parameter")).toBe(true);
  });

  it("degrades ref and gallery with the minimum config", () => {
    const parser = createWikiparser({ config: MINIMUM_CONFIG });
    const ref = parser.parse('<ref name="r">note</ref>', { retainSyntax: true });
    expect(syntaxNodes(ref.syntax!).some((node) => node.type === "ext")).toBe(false);
    const gallery = parser.parse("<gallery>File:A.png</gallery>", { retainSyntax: true });
    expect(syntaxNodes(gallery.syntax!).some((node) => node.type === "gallery-image")).toBe(false);
  });

  it("parses double underscores after normalizing the config", () => {
    const document = parseWikitext("a\n__TOC__\n__NOTOC__\n", { retainSyntax: true });
    expect(syntaxNodes(document.syntax!).some((node) => node.type === "double-underscore")).toBe(
      true,
    );
  });

  it("requires explicit configuration for localized aliases and language conversion", () => {
    const source = "[[分类:Example]] [[文件:A.png|缩略图]] [[帮助:Example]] -{zh-cn:简;zh-tw:繁;}-";
    const defaults = createWikiparser({
      config: createMediaWikiConfig({ contentLanguage: "zh" }),
    }).compile(source).syntax;
    expect(
      defaults.children.filter((node) => node.type !== "text").map((node) => node.type),
    ).toEqual(["link", "link", "link"]);
    expect(defaults.children.at(-1)?.props.data).toBe(" -{zh-cn:简;zh-tw:繁;}-");

    const config = createMediaWikiConfig({
      contentLanguage: "zh",
      nsid: { 分类: 14, 文件: 6, 帮助: 12 },
      img: { 缩略图: "thumbnail" },
      variants: ["zh", "zh-cn", "zh-tw"],
    });
    const configured = createWikiparser({ config }).compile(source).syntax;
    const nodes = configured.children.filter((node) => node.type !== "text");
    expect(nodes.map((node) => [node.type, node.props.name])).toEqual([
      ["category", "Category:Example"],
      ["file", "File:A.png"],
      ["link", "Help:Example"],
      ["converter", undefined],
    ]);
    expect(nodes[1]?.children[1]?.props.name).toBe("thumbnail");
  });

  it("does not mutate the shared default config across parses", () => {
    const before = structuredClone(MEDIAWIKI_CONFIG);
    parseWikitext("__TOC__");
    parseWikitext("__TOC__");
    expect(MEDIAWIKI_CONFIG).toEqual(before);
    expect(MEDIAWIKI_CONFIG.doubleUnderscore[0]).toEqual([]);
    expect(MEDIAWIKI_CONFIG.excludes).toBeUndefined();
  });

  it("freezes the shared config", () => {
    expect(Object.isFrozen(MEDIAWIKI_CONFIG)).toBe(true);
    expect(Object.isFrozen(MEDIAWIKI_CONFIG.namespaces)).toBe(true);
    expect(Object.isFrozen(MEDIAWIKI_CONFIG.html)).toBe(true);
  });

  it("builds an independent config from deep overrides", () => {
    const config = createMediaWikiConfig({ namespaces: { 3000: "Custom" } });
    expect(config.namespaces[3000]).toBe("Custom");
    expect(config.namespaces[6]).toBe("File");
    expect(config).not.toBe(MEDIAWIKI_CONFIG);
    expect(MEDIAWIKI_CONFIG.namespaces[3000]).toBeUndefined();
    expect(() => createMediaWikiConfig({ html: [] as never })).toThrowError(WikitextParseError);
  });
});
