import { describe, expect, it } from "vitest";
import type { WikitextSyntaxNode } from "react-wikitext/parse";
import { MINIMUM_CONFIG, ZH_CONFIG } from "../helpers/configs";
import { compareRanges, flattenSyntax } from "../helpers/ranges";
import { parse } from "../helpers/parse";

describe.each([
  { name: "default", config: undefined },
  { name: "minimum", config: MINIMUM_CONFIG },
  { name: "zhwiki", config: ZH_CONFIG },
])("syntax ranges ($name) against recorded offsets", ({ config }) => {
  const fileSize = "[[File:X.png|x{{#if:{{#expr:7>=6}}|373|323}}px]]";
  const cases = [
    { name: "empty source", source: "" },
    { name: "plain text with paragraphs", source: "first line\nsecond line\n\nsecond paragraph" },
    { name: "heading and trail", source: "== Head ==\ntext" },
    { name: "quotes", source: "''italic'' '''bold''' '''''both''''' unfinished '''" },
    { name: "internal links", source: "[[A]] [[B|label]] [[C#section|deep]]" },
    { name: "templates and parameters", source: "{{Tpl|a=1|{{Nested|x}}|positional}}" },
    { name: "lists", source: "* one\n** nested\n*# mixed\n; term : definition\n: indent\n" },
    {
      name: "table with implicit header row",
      source: '{| class="wikitable"\n|+ Caption\n! H1 !! H2\n|-\n| a || b\n|}',
    },
    {
      name: "table with explicit rows",
      source: '{| class="wikitable"\n|-\n! H1\n! H2\n|-\n| a\n| b\n|}',
    },
    {
      name: "html open close and void",
      source: '<div class="x"><b>hi</b><br><span title="t">there</span></div>',
    },
    { name: "self-closing html tags", source: "<br/> <br /> <span/> <span /> <div/>x</div>" },
    { name: "self-closing extension tag", source: '<ref name="x"/>' },
    {
      name: "file parameters",
      source: "[[File:x.png|thumb|alt=a|[[b]]|caption=Cap text|link=Target|200px]]",
    },
    { name: "empty quoted attributes", source: '<div class="">x</div>' },
    {
      name: "extension tags",
      source: '<ref name="r">note [[L]]</ref>\n<nowiki>&amp; [[x]]</nowiki>\n<pre>a\nb</pre>',
    },
    { name: "repeated text", source: "aa aa aa [[aa|aa]] {{aa|aa}}" },
    { name: "unicode and emoji", source: "中文 😀 [[条目|显示]] {|x|}" },
    { name: "crlf input", source: "== Head ==\r\ntext\r\n* item\r\n" },
    {
      name: "mixed html and table attributes",
      source: '<span class="x" title="t" id="q">hi</span>\n{| style="a" data-x=1\n| a\n|}',
    },
    { name: "empty parameters and defaults", source: "{{T|}} {{T|a=}} {{{x|}}} {{|}}" },
    { name: "consecutive empty parameters", source: "{{T||a=||=|b}} {{T||||}}" },
    { name: "empty link labels", source: "[[A|]] [[A (b)|]]" },
    {
      name: "include contents matching opening tags",
      source: "a<noinclude>n</noinclude>b<includeonly>i</includeonly>c",
    },
    {
      name: "empty and repeated include contents",
      source:
        "<includeonly></includeonly><includeonly>includeonly</includeonly><onlyinclude></onlyinclude>",
    },
    {
      name: "external file link with a retained parameter name",
      source: "[[File:X.png|link=mailto:file@example.com]]",
    },
    {
      name: "file size alt and external link parameters",
      source: "[[File:X.png|1px|alt=Test|link=https://example.com/x]]",
    },
    { name: "empty file parameters", source: "[[File:X.png||alt=|link=|caption=]]" },
    {
      name: "file captions containing nested equals signs",
      source:
        "[[File:X.png|thumb|<center>Caption<ref>{{Cite|url=https://example.org}}</ref></center>]]",
    },
    {
      name: "file sizes containing parser functions",
      source: fileSize,
    },
    {
      name: "extension contents matching opening tag delimiters",
      source: '<nowiki><</nowiki><nowiki>></nowiki><ref name="x">>x</ref>',
    },
    {
      name: "converter empty flags and rules",
      source: "-{}- -{|}- -{zh-hans:;zh-hant:;}- -{H|zh-cn:;zh-tw:}-",
    },
    {
      name: "empty attributes around quoted delimiters",
      source: '<span title="a>b" class="" data-x=\'\'>x</span><ref name=""/><nowiki/>',
    },
    {
      name: "unicode before empty nodes with normalized newlines",
      source: "中文 😀\r\n{{T||a=}} [[A|]]\r\n<includeonly>i</includeonly>",
    },
  ];

  it.each(cases)("$name", ({ source }) => {
    if (source === fileSize && config === MINIMUM_CONFIG) {
      // 录制样本把未注册函数的两个竖线当成了文件选项。完整调用只占一个字段。
      const nodes = flattenSyntax(parse(source, { config }).syntax!);
      expect(
        nodes.map(({ path, node: { type, range } }) => [path, type, range[0], range[1]]),
      ).toEqual([
        ["0", "root", 0, 48],
        ["0.0", "file", 0, 48],
        ["0.0.0", "link-target", 2, 12],
        ["0.0.0.0", "text", 2, 12],
        ["0.0.1", "image-parameter", 13, 46],
        ["0.0.1.0", "text", 13, 46],
      ]);
      return;
    }
    expect(compareRanges(source, config)).toEqual([]);
  });
});

function syntaxNodes(node: WikitextSyntaxNode): WikitextSyntaxNode[] {
  return flattenSyntax(node).map((entry) => entry.node);
}

describe("source range regressions", () => {
  it.each([
    { source: "{{T|}}", type: "parameter", range: [4, 4] },
    { source: "{{T|a=}}", type: "parameter-value", range: [6, 6] },
    { source: "{{{x|}}}", type: "arg-default", range: [5, 5] },
    { source: "[[A|]]", type: "link-text", range: [4, 4] },
  ])("anchors $type in $source after its delimiter", ({ source, type, range }) => {
    const root = parse(source).syntax!;
    const node = syntaxNodes(root).find((candidate) => candidate.type === type)!;
    expect(node.range).toEqual(range);
    expect(node.position.start).toEqual({ line: 1, column: range[0]! + 1, offset: range[0] });
    expect(node.position.end).toEqual(node.position.start);
  });

  it.each([
    ["[[A||]]", "link-text", 4, 5],
    ["=====", "heading-title", 2, 3],
  ] as const)(
    "keeps repeated delimiters at their actual position in %s",
    (source, type, start, end) => {
      const field = syntaxNodes(parse(source).syntax!).find((node) => node.type === type);
      expect(field?.range).toEqual([start, end]);
      expect(field?.children[0]?.props.data).toBe(source.slice(start, end));
    },
  );

  it("locates include content after the opening tag", () => {
    const source = "a<noinclude>n</noinclude>b<includeonly>i</includeonly>c";
    const include = syntaxNodes(parse(source).syntax!).find((node) => node.type === "include")!;
    expect(include.children.map((node) => node.range)).toEqual([
      [38, 38],
      [39, 40],
    ]);
    expect(source.slice(...include.children[1]!.range)).toBe("i");
  });

  it("uses LF and UTF-16 offsets for empty values after CRLF and emoji", () => {
    const document = parse("中文 😀\r\n{{T|a=}}");
    const root = document.syntax!;
    const value = syntaxNodes(root).find((node) => node.type === "parameter-value")!;
    expect(root.range).toEqual([0, document.source.length]);
    expect(value.range).toEqual([12, 12]);
    expect(value.position).toEqual({
      start: { line: 2, column: 7, offset: 12 },
      end: { line: 2, column: 7, offset: 12 },
    });
  });

  it.each([
    "[[File:X.png|link=mailto:file@example.com]]",
    "[[File:X.png|1px|alt=Test|link=https://example.com/x]]",
  ])("keeps file parameter contents within the source: %s", (source) => {
    const root = parse(source, { config: MINIMUM_CONFIG }).syntax!;
    const check = (node: WikitextSyntaxNode): void => {
      expect(node.position.start.offset).toBe(node.range[0]);
      expect(node.position.end.offset).toBe(node.range[1]);
      for (const child of node.children) {
        expect(child.range[0]).toBeGreaterThanOrEqual(node.range[0]);
        expect(child.range[1]).toBeLessThanOrEqual(node.range[1]);
        if (child.type === "text") {
          expect(source.slice(...child.range)).toBe(child.props.data);
        }
        check(child);
      }
    };
    check(root);
    const link = syntaxNodes(root).find(
      (node) => node.type === "image-parameter" && node.children[0]?.props.data === "link=",
    )!;
    expect(link.children.map((node) => source.slice(...node.range)).join("")).toBe(
      source.slice(...link.range),
    );
  });

  it("preserves attribute values and their owning token ranges", () => {
    const source = `<span title="a&amp;b" class="" data-x=''>x</span>`;
    const html = parse(source).syntax!.children[0]!;
    expect(
      html.attributes.map(({ name, value, range }) => ({
        name,
        value,
        source: source.slice(...range),
      })),
    ).toEqual([
      { name: "title", value: "a&b", source: 'title="a&amp;b"' },
      { name: "class", value: null, source: 'class=""' },
      { name: "data-x", value: null, source: "data-x=''" },
    ]);
  });

  it("keeps an empty link target at its source offset", () => {
    const source = "[[|x]]";
    const link = parse(source).syntax!.children[0]!;
    expect(link.type).toBe("link");
    expect(link.children.map((node) => node.range)).toEqual([
      [2, 2],
      [3, 4],
    ]);
    expect(source.slice(...link.children[1]!.range)).toBe("x");
  });
});
