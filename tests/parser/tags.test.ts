import { describe, expect, it } from "vitest";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { createWikiparser, parseWikitext } from "react-wikitext/parse";
import { ZH_CONFIG } from "../helpers/configs";
import { pipeSeparators } from "@/parser/scanner/context";
import { createPairs } from "@/parser/scanner/pairs";

function syntax(source: string) {
  return parseWikitext(source, { retainSyntax: true }).syntax!.children;
}

describe("tag syntax", () => {
  it.each(["nowiki", "math", "syntaxhighlight", "includeonly", "custom"])(
    "skips pair indexing inside literal %s while retaining surrounding template boundaries",
    (name) => {
      const config = createMediaWikiConfig({ ext: [name] });
      const source = "{{T|<" + name + ">{{A}}[[B]]-{R|C}-<ref>D</ref></" + name + ">|x=2}}";
      const pairs = createPairs({ source, config });
      for (const marker of ["{{A", "[[B", "-{R"]) {
        expect(pairs.close(source.indexOf(marker))).toBeUndefined();
      }
      expect(pairs.close(0)).toBe(source.length);
      expect(pipeSeparators(pairs.templateContext, 2, source.length - 2)).toEqual([
        3,
        source.lastIndexOf("|"),
      ]);
    },
  );

  it("pairs nested markup in reference bodies but treats extension attributes literally", () => {
    const source = '<ref name="{{T}}">[[Page|{{Label}}]]</ref>';
    const pairs = createPairs({ source, config: createMediaWikiConfig() });
    expect(pairs.close(source.indexOf("{{T"))).toBeUndefined();
    expect(pairs.close(source.indexOf("[["))).toBe(source.indexOf("</ref>"));
    expect(pairs.close(source.indexOf("{{Label"))).toBe(source.indexOf("]]"));
  });

  it("skips comments in HTML attributes but ends extension openings at the first >", () => {
    const html = '<span <!--x--> title="T">';
    expect(syntax(html)[0]).toMatchObject({
      type: "html",
      range: [0, html.length],
      attributes: [{ name: "title", value: "T" }],
    });

    const open = "<nowiki <!--x-->";
    const body = " />{{lc:A}}";
    const [ext, tail] = syntax(open + body + "</nowiki>tail");
    expect(ext!.children[1]).toMatchObject({
      type: "ext-inner",
      range: [open.length, open.length + body.length],
      children: [{ type: "text", props: { data: body } }],
    });
    expect(tail?.props.data).toBe("tail");
  });

  it("bounds unfinished comments by the surrounding extension body", () => {
    const source = "<ref>visible<!--hidden</ref>{{T}}";
    const [ref, next] = syntax(source);
    expect(ref?.children[1]?.children[1]).toMatchObject({
      type: "comment",
      range: [source.indexOf("<!--"), source.indexOf("</ref>")],
      props: { closed: false },
    });
    expect(next?.type).toBe("template");
  });

  it("bounds an unfinished gallery comment by its own caption", () => {
    const source = "<gallery>a.png|<!--oops\nb.png|[[Page|label]]</gallery>tail";
    const [gallery, tail] = syntax(source);
    const [first, second] = gallery!.children[1]!.children;
    expect(first!.children[1]!.children).toMatchObject([
      {
        type: "comment",
        range: [source.indexOf("<!--"), source.indexOf("\n")],
        props: { closed: false },
      },
    ]);
    expect(second!.children[1]!.children).toMatchObject([
      {
        type: "link",
        range: [source.indexOf("[["), source.indexOf("</gallery>")],
        props: { name: "Page" },
      },
    ]);
    expect(tail?.props.data).toBe("tail");
  });

  it("only pairs converters in pre, including nested conversion inside literal comments", () => {
    const source = "<pre>{{T}}[[P]]-{R|[[A}-<nowiki>-{R|B}-</nowiki><!-- -{R|x-{}-y}- --></pre>";
    const pairs = createPairs({ source, config: ZH_CONFIG });
    for (const marker of ["{{T", "[[P", "<nowiki>", "<!--"]) {
      expect(pairs.close(source.indexOf(marker))).toBeUndefined();
    }
    expect(createWikiparser({ config: ZH_CONFIG }).parse(source).ast.children[0]).toMatchObject({
      type: "extension",
      name: "pre",
      raw: "{{T}}[[P]][[AB<!-- xy -->",
    });
  });

  it("decodes only terminated HTML entities in attribute values", () => {
    const source = '<span title="A &amp; B &amp &#65; &#65">';
    expect(syntax(source)[0]!.attributes[0]?.value).toBe("A & B &amp A &#65");
  });

  it("keeps template delimiters inside HTML attributes and preserves the following key", () => {
    const source = '<span title="{{T|x="a b"|y=1}}" hidden>x</span>';
    const open = syntax(source)[0]!;
    expect(
      open.attributes.map(({ name, value, range }) => [name, value, source.slice(...range)]),
    ).toEqual([
      ["title", '{{T|x="a b"|y=1}}', 'title="{{T|x="a b"|y=1}}"'],
      ["hidden", null, "hidden"],
    ]);
    const title = open.children[0]!.children.find((node) => node.props.name === "title")!;
    const value = title.children[1]!;
    expect(value.children[0]?.type).toBe("template");
    expect(value.children[0]?.range).toEqual(value.range);
  });

  it("distinguishes self-closing tags, empty pairs and verbatim bodies", () => {
    const tags = syntax("<ref/><ref></ref><nowiki/><nowiki>{{T}}|[[A]]</nowiki>");
    expect(tags.map((tag) => tag.props.selfClosing)).toEqual([true, false, true, false]);
    const bodies = tags.map((tag) => tag.children[1]!);
    expect(bodies.map((body) => body.children.map((child) => child.props.data))).toEqual([
      [],
      [""],
      [""],
      ["{{T}}|[[A]]"],
    ]);
    expect(bodies[0]!.range).toEqual([5, 5]);
    expect(bodies[1]!.range).toEqual([11, 11]);
  });

  it("accepts mixed-case tags and starts reference blocks after the first newline", () => {
    const source = "<rEf>* first\n* second</ReF >tail";
    const [ref, tail] = syntax(source);
    expect(ref?.props.name).toBe("ref");
    const body = ref!.children[1]!;
    expect(body.children.map((child) => [child.type, source.slice(...child.range)])).toEqual([
      ["text", "* first\n"],
      ["list", "* "],
      ["text", "second"],
    ]);
    expect(tail?.props.data).toBe("tail");
  });

  it("keeps only direct reference definitions visible inside references", () => {
    const source = "<references>[[A]]<ref name=r>[[B]]</ref>text</references>";
    const body = syntax(source)[0]!.children[1]!;
    expect(body.children.map((child) => [child.type, source.slice(...child.range)])).toEqual([
      ["noinclude", "[[A]]"],
      ["ext", "<ref name=r>[[B]]</ref>"],
      ["noinclude", "text"],
    ]);
  });

  it.each([
    ["<!--", "comment"],
    ["<includeonly>", "include"],
  ])("keeps the rest of the source in an unclosed %s", (opening, type) => {
    const tail = "</div>\n{{T}}";
    const source = "😀" + opening + tail;
    const nodes = syntax(source);
    expect(nodes).toHaveLength(2);
    const token = nodes[1]!;
    expect(token.type).toBe(type);
    expect(token.props.closed).toBe(false);
    expect(token.range).toEqual([2, source.length]);
    expect(token.children.at(-1)?.props.data).toBe(tail);
  });
});
