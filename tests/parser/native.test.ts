import { describe, expect, it } from "vitest";
import { createMediaWikiConfig } from "@/configs";
import { flattenNodes } from "@/ast";
import { createWikiparser, type WikitextSyntaxNode } from "@/parse";

const parser = createWikiparser();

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
    function check(node: WikitextSyntaxNode) {
      if (node.type === "text") expect(node.props.data).toBe(source.slice(...node.range));
      let offset = node.range[0];
      for (const child of node.children) {
        expect(child.range[0]).toBeGreaterThanOrEqual(offset);
        expect(child.range[1]).toBeLessThanOrEqual(node.range[1]);
        offset = child.range[1];
        check(child);
      }
    }
    check(syntax);
  });
});
