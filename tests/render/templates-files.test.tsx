import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WikitextImageResolver } from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import { ZH_CONFIG } from "../helpers/configs";
import { prepare, renderView, renderViewWithConfig } from "../helpers/parse";

function render(source: string, resolveImage?: WikitextImageResolver): string {
  return renderViewWithConfig(source, ZH_CONFIG, {}, resolveImage ? { resolveImage } : {});
}

describe("templates and parser functions", () => {
  it("renders standalone templates as block cards with parameters", () => {
    const html = render("{{Infobox|name=x|1|2}}");
    expect(html).toContain("wikitext-template--block");
    expect(html).toContain("Template not expanded: Infobox");
    expect(html).toContain("wikitext-template__param-name");
    expect(html).toContain("name");
    expect(html).toContain("1");
  });

  it("renders inline templates as compact badges", () => {
    const html = render("before {{Tpl}} after");
    expect(html).toContain("wikitext-template--inline");
    expect(html).toContain("before");
    expect(html).toContain("after");
  });

  it("renders parser functions and arguments without evaluating them", () => {
    const html = render("{{#if:a|b}}\n\n{{{arg|fallback}}}");
    expect(html).toContain("Parser function not evaluated: if");
    expect(html).toContain("wikitext-magic-word--block");
    expect(html).toContain("wikitext-template__param-name");
    expect(html).toContain("wikitext-argument");
    expect(html).toContain("fallback");
  });

  it("shows nested argument names without evaluating their markup or entities", () => {
    const root = document.createElement("div");
    root.innerHTML = render("{{{ a<!--hide-->{{lc:K}} &amp; |fallback}}}");
    expect(root.querySelector(".wikitext-argument")?.textContent).toBe(
      "{{{a{{lc:K}} &amp;}}} ← fallback",
    );
  });

  it("renders nested templates inside parameters as inline badges", () => {
    const html = render("{{Outer|p={{Inner|x}}}}");
    expect(html).toContain("Template not expanded: Outer");
    expect(html).toContain("Template not expanded: Inner");
  });

  it("uses semantic component overrides for templates and files", () => {
    const template = renderToStaticMarkup(
      <WikitextView
        snapshot={prepare("{{Tpl}}")}
        semanticComponents={{
          template: () => <span data-custom="template">custom template</span>,
        }}
      />,
    );
    expect(template).toContain('data-custom="template"');
    expect(template).not.toContain("Template not expanded");
    const file = renderToStaticMarkup(
      <WikitextView
        snapshot={prepare("[[File:X.png]]")}
        semanticComponents={{
          file: () => <span data-custom="file">custom file</span>,
        }}
      />,
    );
    expect(file).toContain('data-custom="file"');
    expect(file).not.toContain("wikitext-file__label");
  });
});

describe("files", () => {
  it("renders a placeholder with file name and caption", () => {
    const html = render("[[File:X.png|thumb|9999px|Cap [[L]]]]");
    expect(html).toContain("<figure");
    expect(html).toContain("wikitext-file--placeholder");
    expect(html).toContain("File: X.png");
    expect(html).toContain("wikitext-link");
    expect(html).toContain("Cap");
    expect(html).not.toContain("<img");
  });

  it("renders inline file placeholders inside paragraphs", () => {
    const html = render("before [[File:X.png]] after");
    expect(html).toContain("<span");
    expect(html).toContain("before");
    expect(html).toContain("after");
  });

  it("uses the MediaWiki 1.43 wrapper, typeof and description link", () => {
    const html = renderView(
      "[[File:X.png|thumb|right|200px|Caption]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(html).toContain('<figure class="mw-halign-right" typeof="mw:File/Thumb"');
    expect(html).toContain('<a class="mw-file-description" href="/wiki/File:X.png">');
    expect(html).toContain('class="mw-file-element"');
    expect(html).toContain("<figcaption>Caption</figcaption>");
  });

  it("treats inline thumbnails as block figures and keeps plain images inline", () => {
    const thumb = renderView(
      "abc [[File:X.png|thumb|Caption]] def",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
      },
    );
    expect(thumb).toContain("<p>abc</p><figure");
    expect(thumb).toContain("</figure><p>def</p>");
    expect(thumb).toContain('typeof="mw:File/Thumb"');

    const plain = renderView(
      "[[File:X.png|200px|Caption]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
      },
    );
    expect(plain).toContain('<span typeof="mw:File"');
    expect(plain).toContain('typeof="mw:File"');
    expect(plain).not.toContain("<figcaption");
  });

  it("breaks the paragraph at the line start before a mid-line thumbnail", () => {
    const html = renderView(
      "上一段文字\n前文[[File:X.png|thumb|Caption]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
      },
    );
    expect(html).toContain("<p>上一段文字</p>");
    expect(html).toContain("<p>前文</p><figure");
  });

  it("maps frame and frameless formats to MediaWiki types and wrappers", () => {
    const framed = renderView(
      "[[File:X.png|frame|Caption]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
      },
    );
    expect(framed).toContain('typeof="mw:File/Frame"');
    expect(framed).not.toContain("mw-default-size");
    expect(framed).toContain("<figcaption");

    const frameless = renderView(
      "[[File:X.png|frameless|120px|right|Caption]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
      },
    );
    expect(frameless).toContain('typeof="mw:File/Frameless"');
    expect(frameless).toContain("mw-halign-right");
  });

  it("adds MediaWiki border and vertical alignment modifier classes", () => {
    const html = renderView(
      "[[File:X.png|thumb|border|baseline|Caption]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
      },
    );
    expect(html).toContain("mw-image-border");
    expect(html).toContain("mw-valign-baseline");
    expect(html).toContain("mw-file-element");
  });

  it("uses a safe resolver image with lazy loading and clamped dimensions", () => {
    const html = render("[[File:X.png|9999px|Caption]]", () => ({
      src: "https://example.com/x.png",
      width: 9_999,
      height: 5,
    }));
    expect(html).toContain('src="https://example.com/x.png"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).toContain('class="mw-file-element"');
    expect(html).toContain('width="4096"');
    expect(html).toContain('height="5"');
    expect(html).toContain('alt="Caption"');
  });

  it("adds MediaWiki file classes for default size and alignment", () => {
    const html = render("[[File:X.png|thumb|left|class=foo|Caption]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(html).toContain('class="mw-default-size mw-halign-left foo"');
    expect(html).toContain('class="mw-file-element"');
  });

  it("keeps mw-default-size when only the resolver provides a width", () => {
    const html = render("[[File:X.png|alt=Test]]", () => ({
      src: "https://example.com/x.png",
      width: 1,
      height: 1,
    }));
    expect(html).toContain("mw-default-size");
    expect(html).toContain('width="1"');
    expect(html).toContain('height="1"');
  });

  it("omits mw-default-size for a source width even if the resolver also returns one", () => {
    const html = render("[[File:X.png|200px]]", () => ({
      src: "https://example.com/x.png",
      width: 120,
      height: 80,
    }));
    expect(html).not.toContain("mw-default-size");
  });

  it("omits mw-default-size for manual thumbnails without a width", () => {
    const html = render("[[File:X.png|thumb=Other.png]]", () => ({
      src: "https://example.com/x.png",
      width: 120,
      height: 80,
    }));
    expect(html).toContain('typeof="mw:File/Thumb"');
    expect(html).not.toContain("mw-default-size");
  });

  it("rejects unsafe resolver image URLs", () => {
    const html = render("[[File:X.png]]", () => ({ src: "javascript:alert(1)" }));
    expect(html).not.toContain("<img");
    expect(html).toContain("File: X.png");
  });

  it("renders block content in template parameter values", () => {
    const html = render("{{T\n|1=\n* a\n* b\n}}");
    expect(html).toContain('class="wikitext-template wikitext-template--block"');
    expect(html).toContain("<ul>");
    expect(html.match(/<li>/gu)).toHaveLength(2);
    expect(html).not.toContain("Unsupported node");
  });

  it("uses explicit alt text and the last unnamed caption", () => {
    const html = render(
      "[[File:X.png|thumb|alt=Alt text|First|Last|lang=zh|class=foo|upright=1.2]]",
      () => ({ src: "https://example.com/x.png" }),
    );
    expect(html).toContain('alt="Alt text"');
    expect(html).toContain("Last");
    expect(html).not.toContain("First");
    expect(html).not.toContain("lang=zh");
  });

  it.each([
    ["alt=[[Page|Label]] <b>and</b> <!--c-->text {{T|x}}", "Label and text {{T|x}}"],
    ["alt=''abc''", "abc"],
    ["alt=x&amp;amp;y<!--c-->", "x&amp;y"],
    ["alt=", ""],
  ])("uses visible text for %s in file and gallery requests and images", (option, expected) => {
    const seen: (string | undefined)[] = [];
    const item = "A.png|" + option + "|Caption";
    const root = document.createElement("div");
    root.innerHTML = render("[[File:" + item + "]]\n<gallery>" + item + "</gallery>", (request) => {
      seen.push(request.alt);
      return { src: "https://example.com/x.png" };
    });
    expect(seen).toEqual([expected, expected]);
    expect(Array.from(root.querySelectorAll("img"), (image) => image.alt)).toEqual(seen);
  });

  it("derives image alt and inline tooltip from the same caption as the resolver", () => {
    const seen: (string | undefined)[] = [];
    const item = "A.png|A <math>a</math> B";
    const root = document.createElement("div");
    root.innerHTML = render("[[File:" + item + "]]\n<gallery>" + item + "</gallery>", (request) => {
      seen.push(request.caption);
      return { src: "https://example.com/x.png" };
    });
    expect(seen).toEqual(["A a B", "A a B"]);
    expect(Array.from(root.querySelectorAll("img"), (image) => image.alt)).toEqual(seen);
    expect(root.querySelector("img")?.parentElement?.title).toBe("A a B");
  });

  it("strips the caption= key from explicit captions", () => {
    const html = render("[[File:X.png|thumb|Unnamed|caption=Cap text]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(html).toContain("Cap text");
    expect(html).not.toContain("Unnamed");
    expect(html).not.toContain("caption=");
  });

  it("resolves link= targets and uses the target as the tooltip", () => {
    const html = renderView(
      "[[File:X.png|1px|alt=Test|link=Target]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(html).toContain('<a href="/wiki/Target" title="Target">');
    expect(html).not.toContain("mw-file-description");
  });

  it("uses the caption as the tooltip for inline custom links", () => {
    const html = renderView(
      "[[File:X.png|1px|Cap text|link=Target]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(html).toContain('title="Cap text"');
  });

  it("registers references in an inline image caption", () => {
    const html = renderView("[[File:X.png|<ref>caption note</ref>]]");
    expect(html).not.toContain("<figcaption");
    expect(html).toContain('class="references"');
    expect(html).toContain("caption note");
  });

  it("keeps caption and reference text when a nested template contains equals signs", () => {
    const citation = "{{Cite|url=https://example.org/?id=1|title=Source}}";
    const html = render(`[[File:X.png|thumb|<center>Caption<ref>${citation}</ref></center>]]`);
    const root = document.createElement("div");
    root.innerHTML = html;
    expect(root.querySelector("figcaption center")?.firstChild?.textContent).toBe("Caption");
    expect(
      root.querySelector("[role='doc-endnotes'] .wikitext-template")?.getAttribute("title"),
    ).toBe(citation);
  });

  it("counts anonymous links in an inline image caption before later links", () => {
    const html = renderView("[[File:X.png|[https://example.com]]] [https://example.org]");
    const root = document.createElement("div");
    root.innerHTML = html;
    expect(root.querySelector("figcaption")).toBeNull();
    expect(root.querySelector('a[href="https://example.org/"]')?.textContent).toBe("[2]");
  });

  it("keeps the resolved target as the tooltip for visible captions", () => {
    const html = renderView(
      "[[File:X.png|thumb|Caption text|link=Target]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(html).toContain('href="/wiki/Target" title="Target"');
    expect(html).toContain("Caption text");
  });

  it("splits fragments, decodes escapes, and normalizes link= titles", () => {
    const html = renderView(
      "[[File:X.png|1px|link=some__target%20page#Frag]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(html).toContain('href="/wiki/some__target page#Frag"');
    expect(html).toContain('title="Some target page"');
  });

  it("links external link= values without going through the description link", () => {
    const html = render("[[File:X.png|1px|alt=Test|link=https://example.com/x]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(html).toContain('<a href="https://example.com/x" rel="nofollow">');
    expect(html).toContain("mw-file-element");
    expect(html).not.toContain("mw-file-description");
  });

  it("renders no link for empty link= and keeps the caption as the wrapper tooltip", () => {
    const plain = renderView(
      "[[File:X.png|1px|alt=Test|link=]]",
      {},
      {
        resolveImage: () => ({ src: "https://example.com/x.png" }),
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(plain).not.toContain("<a");
    expect(plain).toContain(
      '<span><img class="mw-file-element" src="https://example.com/x.png" alt="Test"',
    );

    const captioned = renderView(
      "[[File:X.png|1px|Cap text|link=]]",
      {},
      { resolveImage: () => ({ src: "https://example.com/x.png" }) },
    );
    expect(captioned).not.toContain("<a");
    expect(captioned).toContain('<span title="Cap text"><img');
  });

  it("ignores link= for unresolved placeholders", () => {
    const html = renderView(
      "[[File:X.png|link=Target]]",
      {},
      { resolveLink: (request) => ({ href: `/wiki/${request.target}` }) },
    );
    expect(html).toContain('href="/wiki/File:X.png"');
    expect(html).not.toContain('href="/wiki/Target"');
  });

  it("applies dimensions from file parameters", () => {
    const html = render("[[File:X.png|200x100px]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(html).toContain('width="200"');
    expect(html).toContain('height="100"');
  });

  it("supports height-only sizes, drops zero dimensions, and captions invalid sizes", () => {
    const heightOnly = render("[[File:X.png|x200px]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(heightOnly).toContain('height="200"');
    expect(heightOnly).not.toContain('width="');
    expect(heightOnly).toContain("mw-default-size");

    const widthOnly = render("[[File:X.png|200x0px]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(widthOnly).toContain('width="200"');
    expect(widthOnly).not.toContain('height="');
    expect(widthOnly).not.toContain("mw-default-size");

    const zero = render("[[File:X.png|0px]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(zero).not.toContain('width="');
    expect(zero).not.toContain('height="');
    expect(zero).toContain('title="0px"');
    expect(zero).toContain('alt="0px"');
    expect(zero).toContain("mw-default-size");

    const thumb = render("[[File:X.png|thumb|0px]]", () => ({
      src: "https://example.com/x.png",
    }));
    expect(thumb).toContain("<figcaption>0px</figcaption>");
  });

  it("calls resolveImage with a request and resolver context", () => {
    const resolver = vi.fn((..._args: unknown[]) => ({ src: "https://example.com/x.png" }));
    render("[[File:X.png]]", resolver);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(resolver.mock.calls[0]).toHaveLength(2);
    expect(resolver.mock.calls[0]?.[0]).toMatchObject({ name: "X.png" });
  });

  it("supports an img component slot", () => {
    const html = renderToStaticMarkup(
      <WikitextView
        snapshot={prepare("[[File:X.png]]", {
          resolveImage: () => ({ src: "https://example.com/x.png", alt: "custom alt" }),
        })}
        components={{
          img: ({ src, alt }) => <span data-custom-image={src}>{alt}</span>,
        }}
      />,
    );
    expect(html).toContain('data-custom-image="https://example.com/x.png"');
    expect(html).toContain("custom alt");
    expect(html).not.toContain("<img");
  });
});
