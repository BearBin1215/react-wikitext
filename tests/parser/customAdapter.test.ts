import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createWikitextParser,
  type WikitextParserAdapter,
  type WikitextPoint,
  type WikitextPrimitive,
  type WikitextSyntaxNode,
  type WikitextSyntaxRoot,
} from "react-wikitext/ast";
import { prepareWikitext } from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";

/**
 * 有限语法 adapter：只识别 `== 标题 ==`、`[[目标|标签]]` 与普通段落。
 * 语法树使用 LF 源码的 UTF-16 range，position 与 range 必须一致。
 */
function createLimitedAdapter(): WikitextParserAdapter {
  let source = "";
  let nextId = 0;
  const point = (offset: number): WikitextPoint => {
    const before = source.slice(0, offset);
    const lastBreak = before.lastIndexOf("\n");
    return {
      line: before.split("\n").length,
      column: offset - lastBreak,
      offset,
    };
  };
  const node = (
    type: string,
    start: number,
    end: number,
    children: WikitextSyntaxNode[] = [],
    props: Record<string, WikitextPrimitive> = {},
  ): WikitextSyntaxNode => ({
    id: String(nextId++),
    type,
    range: [start, end],
    position: { start: point(start), end: point(end) },
    props,
    attributes: [],
    children,
  });
  const text = (start: number, end: number): WikitextSyntaxNode =>
    node("text", start, end, [], { data: source.slice(start, end) });

  const inline = (start: number, end: number): WikitextSyntaxNode[] => {
    const slice = source.slice(start, end);
    const children: WikitextSyntaxNode[] = [];
    let cursor = 0;
    const pattern = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(slice))) {
      if (match.index > cursor) {
        children.push(text(start + cursor, start + match.index));
      }
      const linkStart = start + match.index;
      const targetStart = linkStart + 2;
      const targetEnd = targetStart + match[1]!.length;
      const textStart = targetEnd + 1;
      children.push(
        node("link", linkStart, linkStart + match[0].length, [
          node("link-target", targetStart, targetEnd, [text(targetStart, targetEnd)]),
          ...(match[2] === undefined
            ? []
            : [
                node("link-text", textStart, textStart + match[2].length, [
                  text(textStart, textStart + match[2].length),
                ]),
              ]),
        ]),
      );
      cursor = match.index + match[0].length;
    }
    if (cursor < slice.length) {
      children.push(text(start + cursor, end));
    }
    return children;
  };

  return {
    name: "limited-wikitext",
    version: "1.0.0",
    parse(input) {
      source = input;
      nextId = 0;
      const children: WikitextSyntaxNode[] = [];
      let paragraphStart = -1;
      let offset = 0;
      const flushParagraph = (end: number): void => {
        if (paragraphStart >= 0) {
          children.push(...inline(paragraphStart, end));
          paragraphStart = -1;
        }
      };
      for (const line of source.split("\n")) {
        const lineStart = offset;
        const lineEnd = offset + line.length;
        const heading = /^(={1,6})(\s*)(.*?)\s*\1\s*$/u.exec(line);
        if (heading) {
          flushParagraph(lineStart);
          const start = lineStart + heading[1]!.length + heading[2]!.length;
          const end = start + heading[3]!.length;
          children.push(
            node(
              "heading",
              lineStart,
              lineEnd,
              [node("heading-title", start, end, [text(start, end)])],
              { level: heading[1]!.length },
            ),
          );
        } else if (line.trim() === "") {
          // 保留空行分隔符。最后一行可能没有换行符。
          flushParagraph(Math.min(lineEnd + 1, source.length));
        } else if (paragraphStart < 0) {
          paragraphStart = lineStart;
        }
        offset = lineEnd + 1;
      }
      flushParagraph(source.length);
      return node("root", 0, source.length, children) as WikitextSyntaxRoot;
    },
  };
}

const SOURCE = [
  "== Demo ==",
  "",
  "Plain [[Target page|label]] text.",
  "",
  "Second paragraph.",
].join("\n");

it("accepts the adapter's root capitalization rule without retaining syntax", () => {
  const adapter = createLimitedAdapter();
  const parser = createWikitextParser({
    ...adapter,
    parse(source, context) {
      const syntax = adapter.parse(source, context);
      return { ...syntax, props: { ...syntax.props, capitalLinks: false } };
    },
  });
  const requests: string[] = [];
  const parsed = parser.parse("[[Demo]] [[demo]]", { pageName: "Demo" });
  expect(parsed.ast.capitalLinks).toBe(false);
  prepareWikitext(parsed, {
    resolveLink({ target }) {
      requests.push(target);
      return null;
    },
  });
  expect(requests).toEqual(["demo"]);
});

describe("custom adapter integration", () => {
  it("uses explicit site facts and falls back to literal page names when absent", () => {
    const adapter = createLimitedAdapter();
    const parser = createWikitextParser({
      ...adapter,
      parse(source, context) {
        const syntax = adapter.parse(source, context);
        Object.assign(syntax.children[0]!.props, { siteTitle: true, name: "Help:Foo", self: true });
        return syntax;
      },
    });
    const parsed = parser.parse("[[帮助:foo]] [[帮助:foo]] [[Help:Foo]]", { pageName: "Help:Foo" });
    const requests: string[] = [];
    prepareWikitext(parsed, {
      resolveLink({ target }) {
        requests.push(target);
        return null;
      },
    });
    expect(requests).toEqual(["帮助:foo"]);
  });

  it("runs parse → prepare → view through /ast", () => {
    const parser = createWikitextParser(createLimitedAdapter());
    const document = parser.parse(SOURCE, { pageName: "Adapter demo" });
    expect(document.meta.parser).toBe("limited-wikitext");
    expect(document.meta.parserVersion).toBe("1.0.0");
    expect(document.ast.children.map((child) => child.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
    ]);
    const prepared = prepareWikitext(document);
    const html = renderToStaticMarkup(createElement(WikitextView, { snapshot: prepared }));
    expect(html).toContain("<h2");
    expect(html).toContain("Demo");
    expect(html).toContain('class="wikitext-link"');
    expect(html).toContain("label");
  });

  it("preserves a call delimited by the adapter's title ranges inside a text token", () => {
    const source = "[[Page{{#custom:x}}%23Section]]";
    const adapter = createLimitedAdapter();
    const root = adapter.parse(source, { source });
    const link = root.children[0]!;
    const target = link.children[0]!;
    const parser = createWikitextParser({
      ...adapter,
      parse: () => ({
        ...root,
        children: [
          {
            ...link,
            props: { dynamic: true },
            children: [
              { ...target, nameParts: ["Page", [source.indexOf("{{"), source.indexOf("%23")]] },
            ],
          },
        ],
      }),
    });
    const { ast } = parser.parse(source);
    expect(ast.children[0]).toMatchObject({
      children: [
        {
          target: "Page{{#custom:x}}%23Section",
          page: "Page{{#custom:x}}",
          fragment: "Section",
        },
      ],
    });
  });

  it("keeps the trimmed title and trailing newline within the normalized source", () => {
    const parser = createWikitextParser(createLimitedAdapter());
    const { syntax, source } = parser.compile("==  Demo ==\r\n\r\nText\r\n");
    expect(syntax.children[0]?.children[0]).toMatchObject({
      type: "heading-title",
      range: [4, 8],
      children: [{ props: { data: "Demo" } }],
    });
    expect(syntax.children.at(-1)).toMatchObject({
      type: "text",
      range: [source.indexOf("Text"), source.length],
      props: { data: "Text\n" },
    });
  });
});

describe("custom adapter syntax contract", () => {
  const source = "😀\n[[B]]";
  const adapter = createLimitedAdapter();
  const root = adapter.parse(source, { source });
  const text = root.children[0]!;
  const link = root.children[1]!;
  const { start, end } = link.position;

  function compileChildren(children: readonly unknown[]) {
    const parser = createWikitextParser({
      ...adapter,
      parse: () => ({ ...root, children }) as WikitextSyntaxRoot,
    });
    return parser.compile(source).syntax;
  }

  it("accepts adjacent ranges and empty children at a UTF-16 boundary", () => {
    const empty = {
      ...text,
      id: "empty",
      range: [3, 3],
      position: { start, end: start },
      props: { data: "" },
    };
    expect(start).toEqual({ line: 2, column: 1, offset: 3 });
    expect(compileChildren([text, empty, link]).children).toEqual([text, empty, link]);
  });

  it.each([
    ["a repeated ancestor ID", [{ ...text, id: root.id }]],
    ["siblings in reverse source order", [link, text]],
    ["overlapping siblings", [text, { ...text, id: "other" }]],
    ["a child outside its parent", [{ ...link, children: [text] }]],
    [
      "an incorrect line with the correct offset",
      [{ ...link, position: { start: { ...start, line: 1 }, end } }],
    ],
    [
      "an incorrect column with the correct offset",
      [{ ...link, position: { start, end: { ...end, column: 1 } } }],
    ],
    ["missing props", [{ ...text, props: undefined }]],
    ["a non-finite property", [{ ...text, props: { value: Infinity } }]],
    ["missing attributes", [{ ...text, attributes: undefined }]],
    [
      "an attribute outside its owner",
      [{ ...text, attributes: [{ name: "a", value: null, range: link.range }] }],
    ],
    ["missing children on a leaf", [{ ...text, children: undefined }]],
  ] as const)("rejects %s", (_description, children) => {
    expect(() => compileChildren(children)).toThrow(
      expect.objectContaining({ name: "WikitextParseError", code: "PARSE_FAILED" }),
    );
  });
});
