import { renderToStaticMarkup } from "react-dom/server";
import type { Root } from "hast";
import { describe, expect, it } from "vitest";
import { prepareWikitext } from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import type { WikitextSemanticComponents } from "react-wikitext/view";
import { ZH_CONFIG } from "../helpers/configs";
import { parse, renderViewWithConfig } from "../helpers/parse";

function renderWithComponents(
  source: string,
  semanticComponents: WikitextSemanticComponents,
): string {
  return renderToStaticMarkup(
    <WikitextView
      snapshot={prepareWikitext(parse(source, { config: ZH_CONFIG }))}
      semanticComponents={semanticComponents}
    />,
  );
}

function render(source: string): string {
  return renderViewWithConfig(source, ZH_CONFIG);
}

describe("extension tags", () => {
  it("renders nowiki as decoded plain text without parsing markup", () => {
    const html = render("<nowiki>[[x]] &amp; {{y}}</nowiki>");
    expect(html).toContain("[[x]] &amp; {{y}}");
    expect(html).not.toContain("wikitext-nowiki");
    expect(html).not.toContain('class="wikitext-link"');
  });

  it("renders pre with preserved whitespace", () => {
    const html = render("<pre>line 1\n  line 2</pre>");
    expect(html).toContain('<pre class="wikitext-ext-pre"');
    expect(html).toContain("line 1\n  line 2");
  });

  it("preserves multiple terminal newlines in pre textContent", () => {
    const root = document.createElement("div");
    root.innerHTML = render("<pre>A\n\n</pre>");
    expect(root.querySelector("pre")?.textContent).toBe("A\n\n");
  });

  it("removes paired nowiki tags from pre while preserving literal content", () => {
    const paired = render("<pre><nowiki>[[A]]</nowiki></pre>");
    expect(paired).toContain("[[A]]");
    expect(paired).not.toContain("&lt;nowiki&gt;");
    expect(paired).not.toContain('class="wikitext-link"');

    const selfClosing = render("<pre><nowiki/>X</pre>");
    expect(selfClosing).toContain("&lt;nowiki/&gt;X");

    const escaped = render("<pre>&lt;nowiki&gt;X&lt;/nowiki&gt;</pre>");
    expect(escaped).toContain("&lt;nowiki&gt;X&lt;/nowiki&gt;");
  });

  it.each([
    ["attributes", '<nowiki title="x">X</nowiki>'],
    ["opening whitespace", "<nowiki >X</nowiki>"],
    ["closing whitespace", "<nowiki>X</nowiki >"],
  ])("keeps %s nowiki tags visible inside pre", (_name, markup) => {
    const html = render(`<pre>${markup}</pre>`);
    expect(html).toContain("&lt;nowiki");
    expect(html).toContain("&lt;/nowiki");
    expect(html).toContain("X");
  });

  it("renders math and syntaxhighlight placeholders", () => {
    const math = render("<math>x^2</math>");
    expect(math).toContain('class="wikitext-math"');
    expect(math).toContain("x^2");
    const code = render('<syntaxhighlight lang="js">const a = 1;</syntaxhighlight>');
    expect(code).toContain('class="wikitext-ext-code language-js"');
    expect(code).toContain('class="language-js"');
    expect(code).toContain("const a = 1;");
  });

  it("renders gallery placeholders as caption cards", () => {
    const html = render("<gallery>File:A.png|Caption A\nFile:B.png</gallery>");
    expect(html).toContain('class="wikitext-gallery"');
    expect(html.match(/class="wikitext-gallery__item /gu)).toHaveLength(2);
    expect(html.match(/wikitext-gallery__item--placeholder/gu)).toHaveLength(2);
    expect(html).toContain("A.png");
    expect(html).toContain("B.png");
    expect(html).toContain("Caption A");
  });

  it("keeps gallery file origins, option values and structured captions", () => {
    const source =
      "<gallery>File:a.png|alt=A&amp;B|[[Topic|Label]] ''note''\nB.png|Second</gallery>";
    const origins: string[] = [];
    const html = renderViewWithConfig(
      source,
      ZH_CONFIG,
      {},
      {
        resolveImage: ({ name }, { node }) => {
          origins.push(source.slice(node.origin!.start, node.origin!.end));
          return { src: "https://example.com/" + name };
        },
        resolveLink: ({ target }) => ({ href: "/wiki/" + target }),
      },
    );
    expect(origins).toEqual(["File:a.png|alt=A&amp;B|[[Topic|Label]] ''note''", "B.png|Second"]);
    expect(html).toContain('alt="A&amp;B"');
    expect(html).toContain('href="/wiki/Topic"');
    expect(html).toContain("Label</a> <i>note</i>");
    expect(html).not.toContain("alt=A");
  });

  it("keeps non-file pages and caption links separate from image requests", () => {
    const requested: string[] = [];
    const html = renderViewWithConfig(
      "<gallery>Category:Cat|[[Topic|Label]]\nHelp:Intro|Note\n:A.png|Page\n:File:Z.png\nNo suffix</gallery>",
      ZH_CONFIG,
      {},
      {
        resolveImage({ name }) {
          requested.push(name);
          return null;
        },
        resolveLink: ({ target }) => ({ href: "/wiki/" + target.replace(/^:/u, "") }),
      },
    );
    expect(requested).toEqual(["Z.png", "No_suffix"]);
    const root = document.createElement("div");
    root.innerHTML = html;
    expect(Array.from(root.querySelectorAll("a"), (node) => node.getAttribute("href"))).toEqual([
      "/wiki/Category:Cat",
      "/wiki/Topic",
      "/wiki/Help:Intro",
      "/wiki/A.png",
    ]);
    expect(root.textContent).toContain("Category:Cat Label");
    expect(root.textContent).toContain("A.png Page");
  });

  it("skips fragment-only and unexpanded gallery names before calling the resolver", () => {
    const requests: string[] = [];
    prepareWikitext(
      parse("<gallery>%23foo|F\n&#35;foo|H\n_#a|A\n{{T}}.png|T\nFile:|N\nOK.png#x|OK</gallery>"),
      {
        resolveImage({ name }) {
          requests.push(name);
          return null;
        },
      },
    );
    expect(requests).toEqual(["OK.png"]);
  });

  it.each([
    "thumb",
    "left",
    "200px",
    "width=200",
    "class=photo",
    "page=NaN",
    "lang=en",
    "alt = text",
    "caption=second",
  ])("keeps %s as a gallery caption when it is not a gallery option", (value) => {
    const html = render("<gallery>A.png|first|" + value + "</gallery>");
    expect(html).toContain('class="wikitext-gallery__caption">' + value + "</figcaption>");
  });

  it("passes visible gallery alt text without comments, tags or link markup", () => {
    const html = renderViewWithConfig(
      "<gallery>A.png|alt=[[Page|Label]] <b>and</b> <!--c-->text|Caption</gallery>",
      ZH_CONFIG,
      {},
      { resolveImage: () => ({ src: "https://example.com/gallery.png" }) },
    );
    expect(html).toContain('alt="Label and text"');
  });

  it("applies file handlers to gallery entries, including omit and default fallback", () => {
    const html = renderViewWithConfig(
      "<gallery>A.png\nB.png\nC.png</gallery>",
      ZH_CONFIG,
      {},
      {
        handlers: {
          file: (node) =>
            node.name === "A.png"
              ? { type: "text", value: "custom" }
              : node.name === "B.png"
                ? null
                : undefined,
        },
      },
    );
    expect(html).toContain("custom");
    expect(html).not.toContain("B.png");
    expect(html).toContain("C.png");
  });

  it("dispatches the file wrapper and its resolved image once each", () => {
    const html = renderViewWithConfig(
      "[[File:A.png]]\n<gallery>B.png</gallery>",
      ZH_CONFIG,
      {
        semanticComponents: {
          file: ({ children, name }) => <span data-file={name}>{children}</span>,
        },
        components: { img: () => <span data-test="image" /> },
      },
      { resolveImage: () => ({ src: "https://example.com/file.png" }) },
    );
    expect(html.match(/data-file=/gu)).toHaveLength(2);
    expect(html.match(/data-test="image"/gu)).toHaveLength(2);
  });

  it("resolves gallery images and renders poem lines", () => {
    const gallery = renderViewWithConfig(
      "<gallery>File:A.png|Caption A</gallery>",
      ZH_CONFIG,
      {},
      { resolveImage: () => ({ src: "https://example.com/a.png" }) },
    );
    expect(gallery).toContain('src="https://example.com/a.png"');
    expect(gallery).toContain("<figcaption");
    expect(gallery).toContain("wikitext-gallery__item--media");

    // Poem 扩展与 MediaWiki 一致：每个换行一个 `<br>` 加换行符，空行同样如此，内容仍按 wikitext 解析。
    const poem = render("<poem>first\nsecond\n\nthird</poem>");
    expect(poem).toContain('class="poem"');
    expect(poem).toContain("<p>first<br/>\nsecond<br/>\n<br/>\nthird</p>");
    const quoted = render("<poem>''first\nsecond''</poem>");
    expect(quoted).toContain("<p><i>first<br/></i>\nsecond<i></i></p>");

    const bold = render("<poem>'''first\nsecond'''</poem>");
    expect(bold).toContain("<p><b>first<br/></b>\nsecond<b></b></p>");
  });

  it("preserves block structure inside poem content", () => {
    const list = render("<poem>* A\n* B</poem>");
    expect(list).toContain("<ul><li>A<br/>\n</li><li>B</li></ul>");

    const nestedList = render("<poem>* A\n** B\n* C</poem>");
    expect(nestedList).toContain("<li>A<br/>\n<ul><li>B<br/>\n</li></ul></li>");

    const table = render("<poem>{|\n| a\n|}</poem>");
    expect(table).toContain("<table");
    expect(table).toContain("<td>a<br/>\n</td>");
    expect(table).not.toContain("Unsupported node: table");

    const blockHtml = render("<poem><div>x</div></poem>");
    expect(blockHtml).toContain(">x</div>");
    expect(blockHtml).not.toContain("Unsupported node: html");

    const terminalHeading = render("<poem>A\n== ''H'' ==</poem>");
    expect(terminalHeading).toContain('<h2 id="H"><i>H</i></h2>');
    expect(terminalHeading).toContain("<p>A<br/>\n</p>");

    const nonterminalHeading = render("<poem>== H ==\ntext</poem>");
    expect(nonterminalHeading).toContain("<p>== H ==<br/>\ntext</p>");
  });

  it("ignores comment lines and # lines in galleries", () => {
    const html = render("<gallery>File:A.png|A\n<!-- note -->\n# note\nFile:B.png</gallery>");
    expect(html.match(/class="wikitext-gallery__item /gu)).toHaveLength(2);
    expect(html).toContain('<figcaption class="wikitext-gallery__caption">A</figcaption>');
    expect(html).not.toContain("&lt;!--");
  });

  it("strips comments from gallery captions and skips commented file names", () => {
    const html = render(
      "<gallery>File:A.png|A<!-- c -->\nFile:B.png<!-- c -->|B\nFile:C.png</gallery>",
    );
    expect(html.match(/class="wikitext-gallery__item /gu)).toHaveLength(2);
    expect(html).toContain('<figcaption class="wikitext-gallery__caption">A</figcaption>');
    expect(html).toContain("C.png");
    expect(html).not.toContain("B.png");
  });

  it("breaks the paragraph at the line start when a block extension appears mid-line", () => {
    const html = render("上一段文字\n前文<gallery>File:A.png</gallery>");
    expect(html).toContain("<p>上一段文字</p>");
    expect(html).toContain('<p>前文</p><div class="wikitext-gallery"');
  });

  it("keeps poem blocks outside paragraphs alongside reference markers", () => {
    const html = render("before<ref>source</ref><poem>one\ntwo</poem>after\n<references/>");
    expect(html).toContain('</sup></p><div class="poem"');
    expect(html).toContain("<p>one<br/>\ntwo</p></div><p>after</p>");
    expect(html).toContain('href="#cite_note-1"');
    expect(html).toContain('href="#cite_ref-1"');
  });

  it("renders unknown extensions as block source cards when standalone", () => {
    const html = render('<templatestyles src="x"/>');
    expect(html).toContain("Unsupported node: ext");
    expect(html).toContain("templatestyles");
    expect(html).toContain('class="wikitext-unknown wikitext-unknown--block"');
  });

  it("keeps unsupported inline extensions inside the paragraph", () => {
    const html = render("before <templatedata>x</templatedata> after");
    expect(html).toContain("<p>before <span");
    expect(html).toContain('class="wikitext-unknown wikitext-unknown--inline"');
    expect(html).toContain("&lt;templatedata&gt;x&lt;/templatedata&gt;");
  });

  it("lets the Extension slot take over unsupported tags", () => {
    const html = renderWithComponents("<poem>x</poem>", {
      extension: ({ name, block }) => (
        <span data-custom-extension={name} data-block={String(block)} />
      ),
    });
    expect(html).toContain('data-custom-extension="poem"');
    expect(html).toContain('data-block="true"');
    expect(html).not.toContain("Unsupported node");
  });

  it("supports an Extension component slot", () => {
    const html = renderWithComponents("<math>x</math>", {
      extension: ({ name, block }) => (
        <span data-custom-extension={name} data-block={String(block)} />
      ),
    });
    expect(html).toContain('data-custom-extension="math"');
    expect(html).not.toContain('class="wikitext-math"');
  });

  it("bridges extraTags and plugin tags through components", () => {
    const document = prepareWikitext(parse("x"), {
      policy: { extraTags: ["custom-tag"] },
      rehypePlugins: [
        () => (tree: Root) => {
          tree.children.push({
            type: "element",
            tagName: "custom-tag",
            properties: {},
            children: [{ type: "text", value: "plugin content" }],
          });
        },
      ],
    });
    const html = renderToStaticMarkup(
      <WikitextView
        snapshot={document}
        components={{
          "custom-tag": ({ children }) => <span data-bridged="yes">{children}</span>,
        }}
      />,
    );
    expect(html).toContain('data-bridged="yes"');
    expect(html).toContain("plugin content");
    expect(html).not.toContain("custom-tag");
  });

  it("prefers the Reference slot for ref", () => {
    const html = renderWithComponents('<ref name="r">note</ref>', {
      reference: ({ node, number }) => (
        <span data-reference={String(node.name)} data-number={String(number)} />
      ),
      extension: () => <span data-custom-extension="unused" />,
    });
    expect(html).toContain('data-reference="r"');
    expect(html).toContain('data-number="1"');
    expect(html).not.toContain("unused");
    expect(html).toMatch(/id="[^"]*cite_note-r-1"/u);
  });
});
