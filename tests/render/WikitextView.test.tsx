import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parse, prepare, renderView, renderViewWithConfig } from "../helpers/parse";
import { ZH_CONFIG } from "../helpers/configs";
import { WikitextView } from "react-wikitext/view";
import { createWikiparser, parseWikitext } from "react-wikitext/parse";
import { createMediaWikiConfig } from "react-wikitext/configs";
import {
  flattenNodes,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
  type WikitextRoot,
} from "react-wikitext/ast";
import { compileWikitext } from "../helpers/expand";
import {
  prepareWikitext,
  restoreWikitextRenderSnapshot,
  serializeWikitextRenderSnapshot,
} from "react-wikitext/hast";

describe("WikitextView text and structure", () => {
  it("uses native body elements and enables the theme only when requested", () => {
    const source =
      'Text [[A]]\n\n* Item\n\n; Term : Definition\n\n{| class="wikitable"\n| Cell\n|}';
    const snapshot = prepare(source, { resolveLink: () => ({ href: "/wiki/A" }) });
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(<WikitextView snapshot={snapshot} />);
    expect(root.firstElementChild?.className).toBe("wikitext-view");
    expect(
      Array.from(
        root.querySelectorAll("p, ul, li, dl, dt, dd, tbody, tr, td, a"),
        (element) => element.className,
      ),
    ).toEqual(Array(10).fill(""));
    expect(root.querySelector("table")?.className).toBe("wikitable");
    const themed = renderToStaticMarkup(
      <WikitextView snapshot={snapshot} className="wikitext-theme article" />,
    );
    expect(themed).toContain('class="wikitext-view wikitext-theme article"');
  });

  it("renders paragraphs, decodes entities, and folds single newlines", () => {
    const html = renderView("a &amp; b\nc\n\nd");
    expect(html.match(/<p>/gu)).toHaveLength(2);
    expect(html).toContain("a &amp; b c");
  });

  it("keeps spaces between adjacent inline nodes", () => {
    const html = renderView("[[A]] [[B]]");
    expect(html).toContain('</span> <span class="wikitext-link"');
  });

  it("renders headings with stable ids and deduplicates them", () => {
    const html = renderView("== Same ==\n== Same ==\n=== 中文 ===");
    expect(html).toContain('id="Same"');
    expect(html).toContain('id="Same_2"');
    expect(html).toContain('id="中文"');
  });

  it("generates an isolated prefix when idPrefix is omitted", () => {
    const html = renderToStaticMarkup(<WikitextView snapshot={prepare("== A ==")} />);
    expect(html).toMatch(/id="wikitext-[A-Za-z0-9_-]+-A"/u);
  });

  it("renders bold, italic, and combined quotes", () => {
    const html = renderView("''italic'' '''bold''' '''''both'''''");
    expect(html).toContain("<i>italic</i>");
    expect(html).toContain("<b>bold</b>");
    expect(html).toContain("<i><b>both</b></i>");
  });

  it("ignores comments and syntax markers in the preview", () => {
    const html = renderView("a<!-- hidden -->b");
    expect(html).not.toContain("hidden");
    expect(html).toContain("ab");
  });

  it("rejects a parse snapshot at runtime", () => {
    expect(() => renderToStaticMarkup(<WikitextView snapshot={parse("text") as never} />)).toThrow(
      /parse snapshot/u,
    );
  });
});

describe("WikitextView links", () => {
  it("renders internal links as non-navigable text by default", () => {
    const html = renderView("[[Target|Label]]");
    expect(html).toContain('class="wikitext-link"');
    expect(html).toContain('title="Target"');
    expect(html).toContain("Label");
    expect(html).not.toContain("<a ");
  });

  it("uses the page title without the fragment for internal link titles", () => {
    const html = renderView("[[Page#Section|Label]]");
    expect(html).toContain('title="Page"');
    expect(html).not.toContain('title="Page#Section"');
  });

  it("normalizes underscores, whitespace, and the first letter in link titles", () => {
    const html = renderView("[[foo__bar]] [[ foo   baz ]]");
    expect(html).toContain('title="Foo bar"');
    expect(html).toContain('title="Foo baz"');
    expect(html).toContain(">foo__bar</span>");
  });

  it("fills empty internal link labels with pipe-trick titles", () => {
    const html = renderView(
      "[[Page (disambiguation)|]] [[Page|]] [[Namespace:Page (context)|]] [[Help:Page|]] [[Page(context)|]] [[Page（简写）|]]",
    );
    expect(html.match(/>Page<\/span>/gu)).toHaveLength(6);
    expect(html).not.toMatch(/>\s*<\/span>/u);
  });

  it("treats a comment-only label as empty and preserves explicit spaces and converters", () => {
    const root = document.createElement("div");
    root.innerHTML = renderViewWithConfig(
      "[[A|<!--x-->]] [[B (context)|<!--x--><!--y-->]] [[C| <!--x--> ]] [[D|<!--x-->-{}-]] [[|<!--x-->]]",
      ZH_CONFIG,
      {},
      { resolveLink: () => ({ href: "/custom" }) },
    );
    expect(Array.from(root.querySelectorAll("a"), (node) => node.textContent)).toEqual([
      "A",
      "B",
      "  ",
      "",
    ]);
    expect(root.textContent).toContain("[[|]]");
  });

  it("drops the leading colon from auto-generated internal link labels", () => {
    const html = renderView("[[:Category:Foo]] [[:en:Page]] [[:Foo#Section]]");
    expect(html).toContain('title="Category:Foo"');
    expect(html).toContain(">Category:Foo</span>");
    expect(html).toContain(">en:Page</span>");
    expect(html).toContain(">Foo#Section</span>");
    expect(html).not.toContain(">:Category");
    expect(html).not.toContain(">:en");
    expect(html).not.toContain(">:Foo");
  });

  it("uses a resolver for internal links and sanitizes its href", () => {
    const html = renderView(
      "[[Target|Label]]",
      {},
      {
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(html).toContain('href="/wiki/Target"');
    const blocked = renderView(
      "[[Target|Label]]",
      {},
      {
        resolveLink: () => ({ href: "javascript:alert(1)" }),
      },
    );
    expect(blocked).not.toContain("<a ");
  });

  it("maps fragment hrefs into the instance prefix", () => {
    const html = renderView(
      "[[A#Sec|label]]",
      { idPrefix: "one-" },
      {
        resolveLink: () => ({ href: "#Sec" }),
        headingIdStrategy: "instance",
      },
    );
    expect(html).toContain('href="#one-Sec"');
  });

  it("renders links to the current page as MediaWiki self links", () => {
    // 测试解析默认页面名为 `Demo`；MediaWiki 对自链接不生成导航地址。
    const html = renderView("[[Demo]] [[demo]] [[:Demo|alias]] [[Other]]");
    expect(html.match(/class="mw-selflink selflink"/gu)).toHaveLength(3);
    expect(html).not.toContain('href="/wiki/Demo"');
    expect(html).toContain(">alias</a>");
    expect(html).toContain('class="wikitext-link"');
  });

  it.each([false, true])(
    "respects capitalLinks=%s for self links, fragment links and titles after restore",
    async (capitalLinks) => {
      const parser = createWikiparser({ config: createMediaWikiConfig({ capitalLinks }) });
      const source = "[[Demo]] [[demo]] [[%64emo]] [[demo#Sec]] [[Demo#Sec]]";
      const pageName = "Demo";
      const expanded = await compileWikitext("{{T}}", {
        parser,
        pageName,
        templates: { "Template:T": source },
      });
      for (const parsed of [
        parser.parse(source, { pageName }),
        parser.parse(source, { pageName, retainSyntax: true }),
        expanded.snapshot,
      ]) {
        const requests: string[] = [];
        const snapshot = prepareWikitext(
          restoreWikitextSnapshot(serializeWikitextSnapshot(parsed)),
          {
            resolveLink({ target }) {
              requests.push(target);
              return { href: "/target" };
            },
          },
        );
        const root = document.createElement("div");
        root.innerHTML = renderToStaticMarkup(<WikitextView snapshot={snapshot} />);
        expect(requests).toEqual(capitalLinks ? [] : ["demo", "%64emo", "demo#Sec"]);
        expect(root.querySelectorAll("a.selflink")).toHaveLength(capitalLinks ? 3 : 1);
        expect(root.querySelectorAll("a.mw-selflink-fragment")).toHaveLength(capitalLinks ? 2 : 1);
        expect(root.querySelectorAll('a[title="demo"]')).toHaveLength(capitalLinks ? 0 : 3);
      }
    },
  );

  it("renders self links with a fragment as in-page fragment links", () => {
    const html = renderView("[[Demo#Sec]]");
    expect(html).toContain('class="mw-selflink-fragment"');
    expect(html).toContain('href="#Sec"');
  });

  it.each(["Demo", undefined])(
    "links page-less fragments within each view (pageName: %s)",
    (pageName) => {
      const source = "[[#H 2|space]] [[#H_2|underscore]] [[#%2541|percent]]\n== H 2 ==\n== %41 ==";
      const snapshot = prepareWikitext(parseWikitext(source, pageName ? { pageName } : {}));
      const root = document.createElement("div");
      root.innerHTML = renderToStaticMarkup(
        <>
          <WikitextView snapshot={snapshot} />
          <WikitextView snapshot={snapshot} idPrefix="fixed-" />
        </>,
      );
      const views = root.querySelectorAll(".wikitext-view");
      expect(views).toHaveLength(2);
      for (const view of views) {
        const ids = Array.from(view.querySelectorAll("h2"), (heading) => heading.id);
        const hrefs = Array.from(view.querySelectorAll("a.mw-selflink-fragment"), (a) =>
          a.getAttribute("href"),
        );
        expect(hrefs.map((href) => decodeURIComponent(href ?? ""))).toEqual([
          `#${ids[0]}`,
          `#${ids[0]}`,
          `#${ids[1]}`,
        ]);
        expect(hrefs[2]).toContain("%2541");
      }
      expect(root.querySelectorAll('[id="fixed-H_2"]')).toHaveLength(1);
    },
  );

  it.each([
    [undefined, false, "#H"],
    [{ href: "#custom" }, false, "#custom"],
    [{ href: "/custom#H" }, true, "/custom#H"],
    [{ href: "/custom#H" }, false, null],
    [null, true, null],
  ] as const)(
    "honors fragment resolver result %j with relative links set to %s",
    (resolved, allowRelativeLinks, href) => {
      const root = document.createElement("div");
      root.innerHTML = renderView(
        "[[#H|jump]]\n== H ==",
        {},
        {
          policy: { allowRelativeLinks },
          resolveLink: (request) => {
            expect(request).toEqual({ kind: "internal", target: "#H", fragment: "H" });
            return resolved;
          },
        },
      );
      const label = root.querySelector("p > :first-child");
      expect(label?.textContent).toBe("jump");
      expect(label?.tagName).toBe(href ? "A" : "SPAN");
      expect(label?.getAttribute("href")).toBe(href);
    },
  );

  it.each(["", "#REDIRECT "])("keeps nested calls out of %s link routing decisions", (prefix) => {
    const page = "Demo{{#if:x|a|b}}";
    const target = page + "%23Section";
    const calls: unknown[] = [];
    const html = renderView(
      prefix + "[[" + target + "]]",
      {},
      {
        resolveLink(request) {
          calls.push(request);
          return { href: "/wiki/resolved" };
        },
      },
    );
    expect(calls).toEqual([{ kind: "internal", target, page, fragment: "Section" }]);
    expect(html).toContain('href="/wiki/resolved"');
    expect(html).toContain(">" + page + "#Section</a>");
  });

  it("decodes only the outer text when generating labels for dynamic links", () => {
    const root = document.createElement("div");
    root.innerHTML = renderView("[[A%20{{lc:K%23}}%23{{F}}]] [[Page#{{#unknown:x|%23}}]]");
    expect(root.textContent).toBe("A {{lc:K%23}}#{{F}} Page#{{#unknown:x|%23}}");
  });

  it.each(["", "#REDIRECT "])(
    "preserves dynamic fields across both snapshots for %s links",
    (prefix) => {
      const source = prefix + "[[some__&am<!--x-->p;%20{{lc:%23A__B}}%23fr_ag{{F|%20}}]]";
      const parsed = restoreWikitextSnapshot(serializeWikitextSnapshot(parseWikitext(source)));
      const calls: unknown[] = [];
      const prepared = prepareWikitext(parsed, {
        resolveLink(request) {
          calls.push(request);
          return { href: "/custom" };
        },
      });
      const snapshot = restoreWikitextRenderSnapshot(serializeWikitextRenderSnapshot(prepared));
      const root = document.createElement("div");
      root.innerHTML = renderToStaticMarkup(<WikitextView snapshot={snapshot} />);
      const page = "some__&%20{{lc:%23A__B}}";
      const fragment = "fr_ag{{F|%20}}";
      expect(calls).toEqual([
        { kind: "internal", target: page + "%23" + fragment, page, fragment },
      ]);
      const link = root.querySelector("a")!;
      expect(link.title).toBe("Some & {{lc:%23A__B}}");
      expect(link.textContent).toBe(
        prefix ? "Some & {{lc:%23A__B}}#fr ag{{F|%20}}" : "some__& {{lc:%23A__B}}#fr_ag{{F|%20}}",
      );
    },
  );

  it("uses a static page title even when a redirect fragment is dynamic", () => {
    const html = renderView("#REDIRECT [[some_target#fr_ag{{F|%20}}]]");
    expect(html).toContain('title="Some target">Some target#fr ag{{F|%20}}</span>');
  });

  it.each(["", "Demo"])("preserves nested escapes in local fragments for %s", (page) => {
    const html = renderView("[[" + page + "%23part%20{{#unknown:%41|A}}|jump]]");
    expect(html).toContain('href="#part_{{#unknown:%2541|A}}"');
  });

  it("discards stale expression positions after plugins rewrite link fields", () => {
    const html = renderView(
      "#REDIRECT [[{{A}}#{{B}}]]",
      {},
      {
        wikitextPlugins: [
          () => (tree: WikitextRoot) => {
            const redirect = flattenNodes(tree).find((node) => node.type === "redirect")!;
            Object.assign(redirect, { target: "%61_b#c_%64", page: "%61_b", fragment: "c_%64" });
          },
        ],
      },
    );
    expect(html).toContain('title="A b">A b#c d</span>');
  });

  it("keeps Special namespace links out of the self-link path", () => {
    const html = renderView(
      "[[Special:Demo]]",
      {},
      {
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      },
    );
    expect(html).toContain('href="/wiki/Special:Demo"');
    expect(html).not.toContain("mw-selflink");
  });

  it("renders safe external links with MediaWiki rel and no default target", () => {
    const html = renderView("[https://example.com text] https://example.org");
    expect(html).toContain('href="https://example.com/"');
    expect(html).toContain('rel="nofollow"');
    expect(html).not.toContain("target=");
    expect(html).toContain(">text</a>");
    expect(html).toContain("https://example.org");
  });

  it("adds MediaWiki rel tokens when external links open a new window", () => {
    const html = renderView(
      "[https://example.com text]",
      {},
      { policy: { externalLinkTarget: "_blank" } },
    );
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="nofollow noreferrer noopener"');
  });

  it("distinguishes external link kinds and numbers label-less links", () => {
    const html = renderView("[https://example.com] [https://example.com text] https://example.com");
    expect(html).toContain('class="external autonumber"');
    expect(html).toContain('class="external text"');
    expect(html).toContain('class="external free"');
    expect(html).toContain(">[1]</a>");
  });

  it("can omit the external link target", () => {
    const html = renderView(
      "[https://example.com text]",
      {},
      { policy: { externalLinkTarget: null } },
    );
    expect(html).not.toContain("target=");
    expect(html).toContain('rel="nofollow"');
  });

  it("does not create anchors for dangerous protocols", () => {
    const html = renderView("[javascript:alert(1) click]");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain('href="javascript');
  });

  it("renders magic links as plain text without links or cards", () => {
    const html = renderView("ISBN 978-0-306-40615-7, ISBN 0306406152, RFC 1234 and PMID 12345678");
    expect(html).toContain("ISBN 978-0-306-40615-7");
    expect(html).toContain("ISBN 0306406152");
    expect(html).toContain("RFC 1234");
    expect(html).toContain("PMID 12345678");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("wikitext-unknown");
  });

  it("keeps the target text for blocked external links without a label", () => {
    const html = renderView("[javascript:alert(1)]");
    expect(html).not.toContain("<a ");
    expect(html).toContain("javascript:alert(1)");
  });

  it("follows externalLinkTarget for resolver results", () => {
    const html = renderView(
      "[[Target|Label]]",
      {},
      {
        resolveLink: () => ({ href: "https://example.com" }),
        policy: { externalLinkTarget: "_self" },
      },
    );
    expect(html).toContain('target="_self"');
    expect(html).toContain('rel="nofollow"');
  });

  it("lets resolver target win over the external default", () => {
    const html = renderView(
      "[[Target|Label]]",
      {},
      {
        resolveLink: () => ({ href: "https://example.com", target: "_self" }),
      },
    );
    expect(html).toContain('target="_self"');
  });

  it("supports a resolver text label and a semantic Link component", () => {
    const html = renderView(
      "[[Target|Label]]",
      {
        semanticComponents: {
          link: ({ target, href, children }) => (
            <span data-custom-link={href} title={target}>
              {children}
            </span>
          ),
        },
      },
      { resolveLink: () => ({ href: "/wiki/Target", label: "custom" }) },
    );
    expect(html).toContain('data-custom-link="/wiki/Target"');
    expect(html).toContain("custom");
  });

  it("marks mailto resolver links as external for semantic components", () => {
    const html = renderView(
      "[[Mail|mail]]",
      {
        semanticComponents: {
          link: ({ external }) => <span data-external={String(external)} />,
        },
      },
      { resolveLink: () => ({ href: "mailto:test@example.com" }) },
    );
    expect(html).toContain('data-external="true"');
  });
});

describe("WikitextView fallbacks", () => {
  it("supports label overrides at prepare time", () => {
    const html = renderView("[[File:X.png]]", {}, { labels: { filePlaceholder: "文件" } });
    expect(html).toContain("文件: X.png");
  });

  it("renders redirects only for the first semantic node", () => {
    const html = renderView("#REDIRECT [[Target#section]]\nbody");
    expect(html).toContain('class="redirectMsg"');
    expect(html).toContain("<p>Redirect to:</p>");
    expect(html).toContain("Redirect to:");
    expect(html).toContain('class="redirectText"');
    expect(html).toContain("Target#section");
    expect(html).not.toContain("body");
  });

  it("resolves redirect targets through resolveLink", () => {
    const html = renderView(
      "#REDIRECT [[Target#section]]",
      {},
      { resolveLink: (request) => ({ href: `/wiki/${request.target}` }) },
    );
    expect(html).toContain('<a title="Target" href="/wiki/Target#section">Target#section</a>');
  });

  it("keeps nested expressions intact in a redirect label", () => {
    const root = document.createElement("div");
    root.innerHTML = renderView("#REDIRECT [[Page%20{{lc:%23A__B}}%23{{F|%20}}]]");
    expect(root.querySelector(".redirectText")?.textContent).toBe("Page {{lc:%23A__B}}#{{F|%20}}");
  });

  it("normalizes redirect titles and labels", () => {
    const html = renderView(
      "#REDIRECT [[some_target#fr_ag]]",
      {},
      { resolveLink: (request) => ({ href: `/wiki/${request.target}` }) },
    );
    expect(html).toContain('title="Some target"');
    expect(html).toContain(">Some target#fr ag</a>");
  });

  it("renders red links when the resolver reports a missing page", () => {
    const html = renderView(
      "[[missing_page]]",
      {},
      {
        resolveLink: () => ({
          href: "/w/index.php?title=Missing_page&action=edit&redlink=1",
          exists: false,
        }),
      },
    );
    expect(html).toContain('class="new"');
    expect(html).toContain('title="Missing page (page does not exist)"');
  });

  it("applies lang and dir on the container", () => {
    const html = renderView("text", { lang: "ar", dir: "rtl" });
    expect(html).toContain('lang="ar"');
    expect(html).toContain('dir="rtl"');
  });

  it("supports instance prefixes and container props", () => {
    const html = renderView(
      "== A ==",
      {
        idPrefix: "host-",
        className: "extra",
        containerProps: {
          id: "root",
          role: "region",
          "aria-label": "document",
          className: "inner",
        },
      },
      { headingIdStrategy: "instance" },
    );
    expect(html).toContain('id="host-A"');
    expect(html).toContain('class="wikitext-view extra inner"');
    expect(html).toContain('id="root"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="document"');
  });

  it("sanitizes invalid instance prefixes and rejects an empty prefix", () => {
    const html = renderView(
      "== A ==",
      { idPrefix: 'bad "prefix' },
      { headingIdStrategy: "instance" },
    );
    expect(html).toContain('id="badprefixA"');
    const empty = renderView("== A ==", { idPrefix: "" }, { headingIdStrategy: "instance" });
    expect(empty).not.toContain('id="A"');
    expect(empty).toMatch(/id="wikitext-[^"]+-A"/u);
  });

  it("keeps mediawiki anchors without an instance prefix", () => {
    const html = renderToStaticMarkup(
      <WikitextView
        snapshot={prepare("== A ==", { headingIdStrategy: "mediawiki" })}
        idPrefix="host-"
      />,
    );
    expect(html).toContain('id="A"');
    expect(html).not.toContain('id="host-A"');
  });
});
