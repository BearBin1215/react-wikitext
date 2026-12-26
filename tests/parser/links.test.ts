import { describe, expect, it } from "vitest";
import { flattenNodes } from "@/ast";
import { createMediaWikiConfig } from "@/configs";
import type { WikitextSyntaxNode } from "@/parse";
import { parse } from "../helpers/parse";
import { MINIMUM_CONFIG, ZH_CONFIG } from "../helpers/configs";

function childrenOf(node: WikitextSyntaxNode, source: string) {
  return node.children.map((child) => [child.type, source.slice(...child.range)]);
}

describe("internal links and titles", () => {
  it("keeps the first separator and the unmodified target in source coordinates", () => {
    const source = "[[some__page%20name#Detail|A|B]]";
    const link = parse(source).syntax!.children[0]!;
    expect(link.props.name).toBe("Some_page_name");
    expect(childrenOf(link, source)).toEqual([
      ["link-target", "some__page%20name#Detail"],
      ["link-text", "A|B"],
    ]);
  });

  it("honors site aliases and the leading colon that suppresses namespace behavior", () => {
    const source = "[[分类:测试]][[:分类:测试]][[文件:a.png]][[:文件:a.png]]";
    const zh = parse(source, { config: ZH_CONFIG }).syntax!;
    expect(zh.children.map((child) => child.type)).toEqual(["category", "link", "file", "link"]);
    expect(zh.children[2]!.props.name).toBe("File:A.png");
    const minimal = parse(source, { config: MINIMUM_CONFIG }).syntax!;
    expect(minimal.children.every((child) => child.type === "link")).toBe(true);
  });

  it("resolves subpages relative to the current page and preserves a forced main namespace", () => {
    const source = "[[/child]]{{/child}}{{:child}}";
    expect(
      parse(source, { pageName: "User:Example" }).syntax!.children.map((node) => node.props.name),
    ).toEqual(["User:Example/child", "User:Example/child", "Child"]);
  });

  it("distinguishes parser functions inside a title from the page fragment", () => {
    const source = "{{{{#if:1|A|B}}|foo}}[[File:x{{#if:1|a|b}}.png#section|thumb]]";
    const { syntax: root, ast } = parse(source);
    expect(root!.children.map((child) => child.props.dynamic)).toEqual([true, true]);
    expect(flattenNodes(ast).find((n) => n.type === "template")?.name).toBe(
      "Template:{{#if:1|A|B}}",
    );
    expect(flattenNodes(ast).find((n) => n.type === "file")?.name).toBe("X{{#if:1|a|b}}.png");
    expect(childrenOf(root!.children[1]!.children[0]!, source)).toEqual([
      ["text", "File:x"],
      ["magic-word", "{{#if:1|a|b}}"],
      ["text", ".png#section"],
    ]);
  });

  it.each([
    ["Page{{#if:x|a|b}}#Section", "Page{{#if:x|a|b}}", "Section"],
    ["Page{{#unknown:{{T}}}}%23Section", "Page{{#unknown:{{T}}}}", "Section"],
    ["Page#{{T}}", "Page", "{{T}}"],
    ["Page#{{#unknown:[[x]]}}", "Page", "{{#unknown:[[x]]}}"],
    ["A__TOC__B#foo", "A__TOC__B", "foo"],
    ["A__TOC__B#{{T}}", "A__TOC__B", "{{T}}"],
    ["Page{{{k|%23}}}&#35;{{F|a&amp;b}}", "Page{{{k|%23}}}", "{{F|a&amp;b}}"],
    [" A_&am<!--x-->p;{{T}}%<!--y-->23Z ", "A_&{{T}}", "Z"],
    ["A-{zh-cn:#x;zh-tw:y}-{{T}}", "A-{zh-cn:#x;zh-tw:y}-{{T}}", undefined],
  ])("splits only top-level fragments of links and redirects in %s", (raw, page, fragment) => {
    for (const prefix of ["", "#REDIRECT "]) {
      const { ast } = parse(prefix + "[[" + raw + "]]", { config: ZH_CONFIG });
      const node = flattenNodes(ast).find((n) => n.type === "link" || n.type === "redirect");
      expect(node?.type).toBe(prefix ? "redirect" : "link");
      expect(node?.page).toBe(page);
      expect(node?.fragment).toBe(fragment);
    }
  });

  it("stores a converter before a call as a range without truncating the template name", () => {
    const source = "{{A -{zh:x __ y}- {{B}} end }}";
    const { syntax, ast } = parse(source, { config: ZH_CONFIG });
    expect(syntax!.children[0]!.children[0]!.nameParts).toEqual([
      "Template:A_",
      [4, 17],
      "_",
      [18, 23],
      "_end",
    ]);
    expect(ast.children[0]).toMatchObject({
      type: "template",
      name: "Template:A_-{zh:x_y}-_{{B}}_end",
    });
    expect(
      parse("{{A -{zh:x}-}}", { config: ZH_CONFIG }).syntax!.children.map((n) => n.type),
    ).toEqual(["text", "converter", "text"]);
  });

  it.each([
    ["A/../-{zh:x}-", "text"],
    ["A-{zh:/../}-", "text"],
    ["A-{zh:x}-/.._#fragment", "text"],
    ["A/..-{zh:x}-", "link"],
    ["A-{zh:x}-../B", "link"],
    ["A-{zh:/../}-{{T}}/../B", "link"],
  ])("checks relative segments around converters in %s", (title, type) => {
    const { syntax } = parse("[[" + title + "]]", { config: ZH_CONFIG });
    expect(syntax!.children[0]!.type).toBe(type);
  });

  it("leaves invalid nested link delimiters as text, but respects protected references", () => {
    const source = "[[A|[[B]]]][[A|<ref>[[C]]</ref>]]";
    const root = parse(source).syntax!;
    expect(childrenOf(root, source)).toEqual([
      ["text", "[[A|"],
      ["link", "[[B]]"],
      ["text", "]]"],
      ["link", "[[A|<ref>[[C]]</ref>]]"],
    ]);
  });

  it("recovers the innermost target without consuming syntax budget for malformed outer links", () => {
    const depth = 8000;
    const source = "[[x[[".repeat(depth) + "text" + "y]]]]".repeat(depth);
    const syntax = parse(source, { maxSyntaxNodes: 6 }).syntax!;
    expect(syntax.children.map((child) => child.type)).toEqual(["text", "link", "text"]);
    expect(syntax.children[1]?.props.name).toBe("Texty");
  });

  it("uses configured redirect keywords only at the start of the document", () => {
    const source = "#重定向: [[Category:Test#Heading|ignored]]";
    expect(parse(source, { config: ZH_CONFIG }).ast.children[0]).toMatchObject({
      type: "redirect",
      target: "Category:Test#Heading",
      fragment: "Heading",
    });
    expect(
      parse("first\n" + source).syntax!.children.some((node) => node.type === "redirect"),
    ).toBe(false);
    expect(parse(source, { config: MINIMUM_CONFIG }).syntax!.children[0]?.type).not.toBe(
      "redirect",
    );
  });
});

describe("files and galleries", () => {
  it("keeps converter ranges and the file extension used for image options", () => {
    const source = "[[File:a -{zh:x}-.svg|lang=zh]][[File:-{zh:y}-.pdf|page=2]]";
    const { syntax, ast } = parse(source, { config: ZH_CONFIG });
    expect(syntax!.children.map((file) => file.children[1]!.props.name)).toEqual(["lang", "page"]);
    expect(syntax!.children[0]!.children[0]!.nameParts).toEqual(["File:A_", [9, 17], ".svg"]);
    expect(
      flattenNodes(ast)
        .filter((n) => n.type === "file")
        .map((file) => file.name),
    ).toEqual(["A_-{zh:x}-.svg", "-{zh:y}-.pdf"]);
  });

  it("exposes only the option value through the children of a value-bearing alias", () => {
    const config = createMediaWikiConfig({ img: { $1dots: "width" } });
    const source = "[[File:A.pdf|upright 2|page 3|4页|120dots|alt=x{{T}}y|link=|thumb]]";
    const file = parse(source, { config }).syntax!.children[0]!;
    expect(
      file.children
        .slice(1)
        .map(({ children, props }) => [
          props.name,
          children.length
            ? source.slice(children[0]!.range[0], children.at(-1)!.range[1])
            : undefined,
        ]),
    ).toEqual([
      ["upright", "2"],
      ["page", "3"],
      ["page", "4"],
      ["width", "120"],
      ["alt", "x{{T}}y"],
      ["link", ""],
      ["thumbnail", undefined],
    ]);
  });

  it("keeps nested caption separators inside the image parameter and locates its size value", () => {
    const source = "[[File:icon.svg|thumb|100x50px|alt=Icon|{{cap|a|b}} [[A|B]]]]";
    const file = parse(source).syntax!.children[0]!;
    expect(file.children.slice(1).map((child) => child.props.name)).toEqual([
      "thumbnail",
      "width",
      "alt",
      "caption",
    ]);
    expect(childrenOf(file.children[2]!, source)).toEqual([["text", "100x50"]]);
    expect(childrenOf(file.children[4]!, source)).toEqual([
      ["template", "{{cap|a|b}}"],
      ["text", " "],
      ["link", "[[A|B]]"],
    ]);
  });

  it("defaults gallery lines to the file namespace and parses captions independently", () => {
    const source = "<gallery>a.png|[[A|B]]\nFile:b.png|b</gallery>";
    const inner = parse(source).syntax!.children[0]!.children[1]!;
    expect(childrenOf(inner, source)).toEqual([
      ["gallery-image", "a.png|[[A|B]]"],
      ["gallery-image", "File:b.png|b"],
    ]);
    expect(inner.children.map((node) => node.props.name)).toEqual(["File:A.png", "File:B.png"]);
  });
});

describe("external links", () => {
  it("pairs IPv6 brackets and link labels inside a file caption", () => {
    const source = "[[File:X.png|[https://[2001:db8::1]:8443/x [[A|label]]]]]";
    const caption = parse(source).syntax!.children[0]!.children[1]!;
    expect(childrenOf(caption, source)).toEqual([
      ["ext-link", "[https://[2001:db8::1]:8443/x [[A|label]]]"],
    ]);
    expect(childrenOf(caption.children[0]!, source)).toEqual([
      ["ext-link-url", "https://[2001:db8::1]:8443/x"],
      ["ext-link-text", "[[A|label]]"],
    ]);
  });

  it("uses the site protocol list while allowing protocol-relative bracketed links", () => {
    const config = createMediaWikiConfig({ protocol: "web+wiki://" });
    const source = "[//example.org x] WEB+WIKI://example.org https://example.org";
    expect(childrenOf(parse(source, { config }).syntax!, source)).toEqual([
      ["ext-link", "[//example.org x]"],
      ["text", " "],
      ["free-ext-link", "WEB+WIKI://example.org"],
      ["text", " https://example.org"],
    ]);
  });

  it("keeps entity terminators and URL parentheses, dropping prose punctuation", () => {
    const source = "(https://example.org/a), https://example.org/(b). https://example.org/a&amp;!";
    const links = parse(source).syntax!.children.filter((node) => node.type === "free-ext-link");
    expect(links.map((node) => source.slice(...node.range))).toEqual([
      "https://example.org/a",
      "https://example.org/(b)",
      "https://example.org/a&amp;",
    ]);
  });

  it("recognizes complete magic links only at word boundaries", () => {
    const source = "ISBN 978-0-306-40615-7, RFC 1234, PMID 567. xRFC 1 ISBN 0306406152a";
    const links = parse(source).syntax!.children.filter((node) => node.type === "magic-link");
    expect(links.map((node) => source.slice(...node.range))).toEqual([
      "ISBN 978-0-306-40615-7",
      "RFC 1234",
      "PMID 567",
    ]);
  });
});
