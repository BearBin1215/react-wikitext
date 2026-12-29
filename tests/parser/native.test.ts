import { describe, expect, it } from "vitest";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { flattenNodes } from "react-wikitext/ast";
import { createWikiparser } from "react-wikitext/parse";
import { expectSyntaxRanges, syntaxNodes } from "../helpers/syntax";
import { ZH_CONFIG } from "../helpers/configs";

const parser = createWikiparser({ config: ZH_CONFIG });

describe("nested syntax boundaries", () => {
  it("uses only own alias entries for both kinds of behavior switches", () => {
    const config = createMediaWikiConfig({
      doubleUnderscore: [
        ["constructor", "show"],
        ["toString", "Hide"],
        { show: "toc" },
        { Hide: "notoc" },
      ],
    });
    const { syntax } = createWikiparser({ config }).compile(
      "__Constructor____toString____SHOW____Hide__",
    );
    expect(syntax.children.map((child) => child.props.name)).toEqual([
      "constructor",
      "toString",
      "toc",
      "notoc",
    ]);
    expect(structuredClone(syntax)).toEqual(syntax);
  });

  it("honors case-sensitive titles while keeping the original target", () => {
    const config = createMediaWikiConfig({ capitalLinks: false });
    const source = "[[help:foo]] {{lower}}";
    const { syntax } = createWikiparser({ config }).compile(source);
    expect(syntax.children[0]?.props.name).toBe("Help:foo");
    expect(syntax.children[2]?.props.name).toBe("Template:lower");
    expect(parser.compile(source).syntax.children[0]?.props.name).toBe("Help:Foo");
  });

  it("resolves overlapping redirect aliases independently of configuration order", () => {
    const config = createMediaWikiConfig({ redirection: ["#go", "#goto"] });
    expect(createWikiparser({ config }).compile("#GOTO [[P]]").syntax.children[0]?.type).toBe(
      "redirect",
    );
  });

  it("checks the site function list for both ordinary and hash-prefixed aliases", () => {
    const config = createMediaWikiConfig({ functionHook: [] });
    const source = "{{uc:x}}{{#if:x|a|b}}{{PAGENAME}}";
    const syntax = createWikiparser({ config }).compile(source).syntax;
    expect(syntax.children.map((child) => child.type)).toEqual(["template", "text", "magic-word"]);
  });

  it("uses the site's longest visible alias and retains the original modifier", () => {
    const alias = "#site-" + "custom".repeat(8);
    const modifier = "substitute-" + "local".repeat(9);
    const config = createMediaWikiConfig({
      parserFunction: [{ [alias]: "uc" }, { [alias.toUpperCase()]: "lc" }, [], [modifier]],
    });
    const custom = createWikiparser({ config });
    const prefix = "  " + modifier.toUpperCase() + " :";
    const comment = "<!--" + "|:".repeat(100) + "-->";
    const name =
      " " + comment + " " + alias.slice(0, 6) + comment + alias.slice(6) + "  " + comment;
    const source = "{{" + prefix + name + ":x}}{{" + name.toUpperCase() + ":y}}";
    const { syntax } = custom.compile(source);
    expect(syntax.children.map((node) => node.props)).toEqual([
      { name: "uc", modifier: prefix },
      { name: "lc", modifier: "" },
    ]);
    expect(source.slice(...syntax.children[0]!.children[0]!.range)).toBe(name);
    expect(custom.compile("{{" + alias + "  z:x}}").syntax.children[0]?.type).toBe("text");
  });

  it.each([" }}", " :x}}"])("keeps deeply nested unknown names ending in %s as text", (suffix) => {
    const depth = 8_000;
    const source = "{{#bad ".repeat(depth) + "abc" + suffix.repeat(depth);
    const { syntax } = parser.compile(source, { maxSyntaxNodes: 2 });
    expect(syntax.children).toMatchObject([{ type: "text", props: { data: source } }]);
  });

  it("does not close a template across unmatched double brackets", () => {
    const source = "{{T|[[unfinished|key=two}}";
    expect(parser.compile(source).syntax.children[0]).toMatchObject({
      type: "text",
      props: { data: source },
    });
  });

  it.each(["-{{a}-", "-{{{a}-", "-{{<!-- }- -->a}-"])(
    "recovers an interrupted converter once the braces in %s remain unmatched",
    (source) => {
      const { syntax } = parser.compile(source + "tail");
      expect(syntax.children).toMatchObject([
        { type: "converter", range: [0, source.length] },
        { type: "text", props: { data: "tail" } },
      ]);
    },
  );

  it.each([
    ["[https://e {{bad]", "tail", "ext-link"],
    ["[[A|{{bad [https://e l]]", "tail ]]", "link"],
    ["[[A|{{bad [https://e l]]]", "tail", "link"],
    ["[[A|{{x]]", "}}after]]", "link"],
    ["[[A|{{#unknown:a|b]]", "|x}}", "link"],
    ["[https://e {{x]", "}}", "ext-link"],
    ["[[A|{{#if:x|y]]|{{Unused}}}}z]]", "tail", "link"],
  ])("recovers the correct closing bracket for %s", (link, tail, type) => {
    expect(parser.compile(link + tail).syntax.children).toMatchObject([
      { type, range: [0, link.length] },
      { type: "text", props: { data: tail } },
    ]);
  });

  it("recovers a link inside a branch without changing the original argument boundaries", () => {
    const branch = "[[A|{{bad]]|{{Unused}}}}]]";
    const source = "{{#if:|" + branch + "|OK}}";
    const call = parser.compile(source).syntax.children[0]!;
    expect(call.children.map((field) => source.slice(...field.range))).toEqual([
      "#if",
      "",
      branch,
      "OK",
    ]);
    const body = call.children[2]!.children[1]!.children;
    expect(body[0]?.type).toBe("link");
    expect(source.slice(...body[0]!.range)).toBe("[[A|{{bad]]");
  });

  it("keeps a dynamic template title when the body recovers a converter inside it", () => {
    const source = "{{A-{zh:{{bad}-}}}}";
    const call = parser.compile(source).syntax.children[0]!;
    expect(call).toMatchObject({ type: "template", props: { dynamic: true } });
    expect(call.children[0]!.children.map((part) => part.type)).toEqual([
      "text",
      "converter",
      "text",
    ]);
  });

  it("keeps complete inner calls and protected delimiters when recovering a link", () => {
    const link = "[[A|{{bad<nowiki>]]</nowiki>{{X|]]}}]]";
    const { syntax } = parser.compile(link + "tail");
    expect(syntax.children).toMatchObject([
      { type: "link", range: [0, link.length] },
      { type: "text", props: { data: "tail" } },
    ]);
    expect(syntax.children[0]!.children[1]!.children.map((part) => part.type)).toEqual([
      "text",
      "ext",
      "template",
    ]);
  });

  it.each([
    ["{{X|x|y}}", "template"],
    ["{{{n|1}}}", "arg"],
  ])("keeps %s after a hyphen inside its original parameter", (call, type) => {
    const source = "{{T|-" + call + "|k=2}}";
    const outer = parser.compile(source).syntax.children[0]!;
    expect(outer.range).toEqual([0, source.length]);
    expect(outer.children.slice(1).map((part) => source.slice(...part.range))).toEqual([
      "-" + call,
      "k=2",
    ]);
    expect(outer.children[1]!.children[1]!.children).toMatchObject([
      { type: "text", props: { data: "-" } },
      { type, range: [5, 5 + call.length] },
    ]);
  });

  it.each(["[https://e l", "[https://e l]", "[https://e l]x", "[https://e [https://z l"])(
    "preserves the enclosing internal link and parameter around %j",
    (label) => {
      const link = "[[A|" + label + "]]";
      const source = "{{T|" + link + "|k=2}}tail";
      const [outer, tail] = parser.compile(source).syntax.children;
      expect(outer?.type).toBe("template");
      const [, first, second] = outer!.children;
      expect(first!.children[1]!.children).toMatchObject([
        { type: "link", range: [4, 4 + link.length], props: { name: "A" } },
      ]);
      expect(source.slice(...second!.range)).toBe("k=2");
      expect(tail?.props.data).toBe("tail");
    },
  );

  it("treats a second external opening in the label as text up to the first ]", () => {
    const link = "[https://e [https://z l]";
    const [outer, tail] = parser.compile(link + "x]tail").syntax.children;
    expect(outer).toMatchObject({ type: "ext-link", range: [0, link.length] });
    expect(outer!.children[1]!.children).toMatchObject([
      { type: "text", props: { data: "[https://z l" } },
    ]);
    expect(tail?.props.data).toBe("x]tail");
  });

  it.each([
    ["[https://e]", ""],
    ["[https://e]", " x]]"],
    ["[https://e [https://z]", "]]"],
    ["[https://[::1]]", "]"],
    ["[http<!-- -->s://[::1]]", "]"],
  ] as const)("closes the inner URL of [%s%s independently of the outer brackets", (link, tail) => {
    const source = "[" + link + tail;
    const { children } = parser.compile(source).syntax;
    expect(children[1]).toMatchObject({ type: "ext-link", range: [1, link.length + 1] });
    expect(children[2]?.props.data ?? "").toBe(tail);
  });

  it("keeps a closing IPv6 bracket available for preprocessing a template argument", () => {
    const value = "[[https://[::1]]";
    const source = "{{#if:1|" + value + "|else}}";
    const call = parser.compile(source).syntax.children[0]!;
    expect(call.type).toBe("magic-word");
    expect(call.children.slice(1).map((part) => source.slice(...part.range))).toEqual([
      "1",
      value,
      "else",
    ]);
  });

  it.each([
    ["[[A|a\nb]]", "link"],
    ["-{R|[[A|a\nb]]}-", "converter"],
  ])("allows a newline protected by an internal link in %j", (label, type) => {
    const link = "[https://e " + label + "]";
    const [outer, tail] = parser.compile(link + "tail").syntax.children;
    expect(outer).toMatchObject({ type: "ext-link", range: [0, link.length] });
    expect(outer!.children[1]!.children).toMatchObject([
      { type, range: [link.indexOf(label), link.length - 1] },
    ]);
    expect(tail?.props.data).toBe("tail");
  });

  it.each([
    ["[[A|a\nb]]", "ext-link"],
    ["a\nb", "free-ext-link"],
    ["[[A|a\nb]]\nc", "free-ext-link"],
  ])("applies the same newline rules to a URL in double brackets with %j", (label, type) => {
    const source = "[[https://e " + label + "]]";
    const { children } = parser.compile(source).syntax;
    expect(children[1]).toMatchObject({
      type,
      range: type === "ext-link" ? [1, source.length - 1] : [2, 11],
    });
  });

  it.each(["[[A\nB]]", "[[A\nB|text]]", "-{R|a\nb}-"])(
    "ends an external link at a visible newline in %j",
    (label) => {
      const source = "[https://e " + label + "]tail";
      const { children } = parser.compile(source).syntax;
      expect(children[1]).toMatchObject({ type: "free-ext-link", range: [1, 10] });
      expect(children.some((part) => part.type === "ext-link")).toBe(false);
    },
  );

  it("abandons all unfinished external links at a newline", () => {
    const source = "[https://a [https://b\n]] after";
    const { syntax } = parser.compile(source);
    expect(syntax.children.map((part) => [part.type, source.slice(...part.range)])).toEqual([
      ["text", "["],
      ["free-ext-link", "https://a"],
      ["text", " ["],
      ["free-ext-link", "https://b"],
      ["text", "\n]] after"],
    ]);
  });

  it.each(["[https://example.org", "-{zh-cn:word"])(
    "preserves the enclosing template after %s",
    (value) => {
      const source = "{{T|" + value + "|key=two}}";
      const template = parser.compile(source).syntax.children[0]!;
      expect(template.type).toBe("template");
      expect(template.children.slice(1).map((child) => source.slice(...child.range))).toEqual([
        value,
        "key=two",
      ]);
    },
  );

  it("uses visible names while retaining the original comments in the syntax tree", () => {
    const source = "[[A<!--x-->B]] {{{a<!--x-->|b}}} {{T|a<!--|=-->b=1}} {{#i<!--:-->f:x|y}}";
    const doc = parser.parse(source, { retainSyntax: true });
    const nodes = flattenNodes(doc.ast);
    expect(nodes.find((node) => node.type === "link")).toMatchObject({ target: "AB" });
    expect(nodes.find((node) => node.type === "argument")).toMatchObject({ name: "a" });
    expect(nodes.find((node) => node.type === "templateParameter")).toMatchObject({ name: "ab" });
    expect(nodes.find((node) => node.type === "parserFunction")).toMatchObject({ name: "if" });
    expect(doc.syntax?.children[0]?.children[0]?.children[1]?.type).toBe("comment");
  });

  it("distinguishes a character reference from a converter rule separator", () => {
    const source = "-{zh-cn:A&amp;B&#59;C;D;字=>zh-tw:E}-";
    const converter = parser.compile(source).syntax.children[0]!;
    expect(converter.children.slice(1).map((node) => source.slice(...node.range))).toEqual([
      "zh-cn:A&amp;B&#59;C;D",
      "字=>zh-tw:E",
    ]);
  });

  it.each([
    "😀\r\n{{T||a=<!--|-->[[A|x=y]]|{{#if:x|a|b}}}}",
    '<ref name="a">[[File:Example.jpg|thumb|alt=|{{T|x=y}}]]</ref><references/>',
    '{| class="wikitable"\n! A !! B\n|-\n| style="color:red" |{{T|}} || [[A||]]\n|}',
    "<gallery>File:图.png|[[A|B]]\nFile:图二.png|label</gallery>",
    "== X ==<!--trailing-->\n* '''bold''' ''italic'' <nowiki>[[X]]</nowiki>",
  ])("keeps siblings ordered and text anchored in the normalized input for %s", (input) => {
    const { source, syntax } = parser.compile(input);
    expect(syntax.range).toEqual([0, source.length]);
    expectSyntaxRanges(source, syntaxNodes(syntax));
  });
});
