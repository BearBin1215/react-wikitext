import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  flattenNodes,
  getSourceText,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
  toPlainText,
  type WikitextRoot,
} from "react-wikitext/ast";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { prepareWikitext, type WikitextPrepareOptions } from "react-wikitext/hast";
import { createWikiparser, type WikitextParsedSnapshot } from "react-wikitext/parse";
import { WikitextView } from "react-wikitext/view";
import { compileWikitext } from "../helpers/expand";
import { ZH_CONFIG } from "../helpers/configs";
import { renderView, renderViewWithConfig } from "../helpers/parse";

function firstFile(tree: WikitextRoot) {
  return flattenNodes(tree).find((node) => node.type === "file")!;
}

function render(parsed: WikitextParsedSnapshot) {
  const requests: string[] = [];
  const snapshot = prepareWikitext(restoreWikitextSnapshot(serializeWikitextSnapshot(parsed)), {
    headingIdStrategy: "mediawiki",
    resolveLink({ target }) {
      requests.push(target);
      return { href: "/target" };
    },
  });
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(createElement(WikitextView, { snapshot }));
  return { requests, root };
}

describe("site title identity", () => {
  it("matches aliases on the current page and keeps the route for other pages", async () => {
    const pageName = "Help:Foo";
    const source = "[[help:foo]] [[帮助:foo]] [[帮助:f<!--x-->oo%23X]] [[帮助:bar%23X]]";
    const parser = createWikiparser({ config: ZH_CONFIG });
    const direct = parser.parse(source, { pageName });
    const retained = parser.parse(source, { pageName, retainSyntax: true });
    const expanded = await compileWikitext("{{T}}", {
      parser,
      pageName,
      templates: { "Template:T": source },
    });
    expect(direct.ast).toEqual(retained.ast);
    expect(direct.ast).toEqual(parser.build(parser.compile(source, { pageName })));
    for (const parsed of [direct, retained, expanded.snapshot]) {
      const { root, requests } = render(parsed);
      expect(requests).toEqual(["帮助:bar%23X"]);
      expect([...root.querySelectorAll("a.selflink")].map((a) => a.textContent)).toEqual([
        "help:foo",
        "帮助:foo",
      ]);
      expect(root.querySelector("a.mw-selflink-fragment")?.getAttribute("href")).toBe("#X");
      expect(root.querySelector("a[title]")?.getAttribute("title")).toBe("Help:Bar");
    }
  });

  it("normalizes literal and entity accents before comparing titles while keeping URL escapes distinct", async () => {
    const source = "[[e\u0301]] [[e&#769;#X]] [[e%CC%81]] [[e<!--x-->\u0301]] [[e\u0301x]]";
    const parsed = createWikiparser().parse(source, { pageName: "É" });
    const { root, requests } = render(parsed);
    expect(requests).toEqual(["e%CC%81", "e\u0301", "e\u0301x"]);
    expect(root.querySelector("a.mw-selflink-fragment")?.getAttribute("href")).toBe("#X");
    expect(root.querySelector("a:last-child")?.getAttribute("title")).toBe("Éx");
    const result = await compileWikitext("{{#titleparts:e&#769;|1}} {{e\u0301}}", {
      templates: { "Template:É": "matched" },
    });
    expect(result.snapshot.source).toBe("É matched");
  });

  it("matches custom namespaces and mixed-case aliases while preserving case-sensitive pages", () => {
    const parser = createWikiparser({
      config: createMediaWikiConfig({
        namespaces: { 400: "Custom Area" },
        nsid: { "My Prefix": 400 },
        capitalLinks: false,
      }),
    });
    const { requests } = render(
      parser.parse("[[custom_area:bar]] [[MY_prefix:bar]] [[My prefix:Bar]]", {
        pageName: "my_prefix:bar",
      }),
    );
    expect(requests).toEqual(["My prefix:Bar"]);
    expect(render(parser.parse("[[Special:foo]]", { pageName: "Special:foo" })).requests).toEqual([
      "Special:foo",
    ]);
  });

  it("recognizes a main namespace alias on either side of a self-link comparison", () => {
    const parser = createWikiparser({ config: createMediaWikiConfig({ nsid: { Main: 0 } }) });
    for (const pageName of ["Foo", "Main:Foo"]) {
      const { root, requests } = render(
        parser.parse("[[foo]] [[MAIN:foo]] [[Main%3Afoo%23X]] [[Main:bar]]", { pageName }),
      );
      expect(requests).toEqual(["Main:bar"]);
      expect(root.querySelectorAll("a.selflink")).toHaveLength(2);
      expect(root.querySelector("a.mw-selflink-fragment")?.getAttribute("href")).toBe("#X");
      expect(root.querySelector("a[title]")?.getAttribute("title")).toBe("Bar");
    }
  });

  it("uses content language for title case across templates, categories, files and links", () => {
    const config = createMediaWikiConfig({ contentLanguage: "tr-TR" });
    const parser = createWikiparser({ config });
    config.contentLanguage = "en";
    expect(parser.key).not.toBe(createWikiparser({ config }).key);
    const source =
      "{{istanbul}}[[Category:istanbul]][[File:istanbul.png]][[istanbul]][[ßeta]][[ﬃrst]][[ǳeta]][[ᾀ]][[ა]]";
    expect(parser.compile(source).syntax.children.map((node) => node.props.name)).toEqual([
      "Template:İstanbul",
      "Category:İstanbul",
      "File:İstanbul.png",
      "İstanbul",
      "Sseta",
      "Ffirst",
      "ǲeta",
      "ᾈ",
      "ა",
    ]);
    expect(render(parser.parse("[[istanbul]]", { pageName: "İstanbul" })).requests).toEqual([]);
  });

  it("checks UTF-8 bytes before title case, excluding recognized namespace names and fragments", async () => {
    const parser = createWikiparser();
    const full = "界".repeat(83) + "🐼é";
    const fragment = "#" + "x".repeat(600);
    const valid = [
      full,
      "Help:" + full + fragment,
      "Special:" + "x".repeat(512),
      "ȿ" + "x".repeat(253),
    ];
    const invalid = [
      full + "a",
      "unknown:" + full,
      "Special:" + "x".repeat(513),
      "ſ" + "x".repeat(254),
    ];
    const source = [...valid, ...invalid].map((page) => "[[" + page + "]]").join(" ");
    const links = flattenNodes(parser.parse(source).ast).filter((node) => node.type === "link");
    expect(links.map((link) => link.target)).toEqual(valid);
    const long = "Help:" + full + "/x";
    const template = "{{" + long + "}}";
    const expansion = await compileWikitext("{{#titleparts:" + long + "|1}}" + template);
    expect(expansion.snapshot.source).toBe(long + template);
    expect(expansion.stats.providerRequests).toBe(0);
  });

  it("rejects an invalid title record in a serialized tree", () => {
    const snapshot = serializeWikitextSnapshot(createWikiparser().parse("[[Help:foo]]"));
    const link = flattenNodes(snapshot.ast).find((node) => node.type === "link")!;
    Object.assign(link.siteTitle!, { self: "true" });
    expect(() => restoreWikitextSnapshot(snapshot)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT" }),
    );
  });

  it("uses explicit subpage namespaces, respects the root and keeps the source route", async () => {
    const config = createMediaWikiConfig({ subpageNamespaces: [2] });
    const parser = createWikiparser({ config });
    config.subpageNamespaces!.length = 0;
    const pageName = "User:foo_bar/B";
    const source = "[[/子页]] [[../B]] [[../C/#片段]] [[/Some_Page/]] [[../]] [[../../C]] [[:/X]]";
    const { root, requests } = render(parser.parse(source, { pageName }));
    expect(requests).toEqual(["/子页", "../C/#片段", "/Some_Page/", "../", ":/X"]);
    expect(root.querySelector("a.selflink")?.textContent).toBe("User:Foo bar/B");
    expect(
      [...root.querySelectorAll("a[title]")].map((a) => [a.getAttribute("title"), a.textContent]),
    ).toEqual([
      ["User:Foo bar/B/子页", "/子页"],
      ["User:Foo bar/C", "C#片段"],
      ["User:Foo bar/B/Some Page", "Some_Page"],
      ["User:Foo bar", "User:Foo bar"],
      ["/X", "/X"],
    ]);
    expect(root.textContent).toContain("[[../../C]]");
    expect(
      render(parser.parse("[[/子页]]", { pageName: "Demo" })).root.querySelector("a")?.title,
    ).toBe("/子页");
    const result = await compileWikitext("{{/child}}{{../C/}}", {
      parser,
      pageName,
      templates: { "User:Foo_bar/B/child": "a", "User:Foo_bar/C": "b" },
    });
    expect(result.snapshot.source).toBe("ab");
  });

  it("identifies the subpage abbreviation before folding spaces and underscores", () => {
    const parser = createWikiparser({ config: createMediaWikiConfig({ subpageNamespaces: [2] }) });
    const source =
      "[[../Bar_/#Z]] [[../Bar%20/]] [[/X/_]] [[../Some_Page]] [[../A__B#Frag]] [[/X/%20]]";
    const { root, requests } = render(parser.parse(source, { pageName: "User:Foo/Bar" }));
    expect(requests).toEqual(["/X/_", "../Some_Page", "../A__B#Frag", "/X/%20"]);
    expect(root.querySelector("a.mw-selflink-fragment")?.getAttribute("href")).toBe("#Z");
    expect([...root.querySelectorAll("a")].map((a) => [a.title, a.textContent])).toEqual([
      ["", "Bar_#Z"],
      ["", "Bar "],
      ["User:Foo/Bar/X/", "/X/_"],
      ["User:Foo/Some Page", "User:Foo/Some_Page"],
      ["User:Foo/A B", "User:Foo/A__B#Frag"],
      ["User:Foo/Bar/X", "X"],
    ]);
  });

  it("retains the suffix as a separate source span inside the link label", () => {
    const parser = createWikiparser({ config: createMediaWikiConfig({ linkTrail: "s𐐷" }) });
    const parsed = parser.parse("''[[cat|kitten]]s𐐷''! [[Category:A]]s [[cat]]ssx");
    const links = flattenNodes(parsed.ast).filter((node) => node.type === "link");
    expect(
      links.map((node) => [node.target, toPlainText(node), getSourceText(parsed, node)]),
    ).toEqual([
      ["cat", "kittens𐐷", "[[cat|kitten]]s𐐷"],
      ["cat", "catss", "[[cat]]ss"],
    ]);
    expect(getSourceText(parsed, links[0]!.children.at(-1)!)).toBe("s𐐷");
    expect(render(parsed).root.querySelector("i a")?.textContent).toBe("kittens𐐷");
  });

  it("uses site titles for redirects and file links with distinct route decoding", () => {
    const requests: string[] = [];
    const titles: (string | undefined)[] = [];
    const options: WikitextPrepareOptions = {
      resolveImage: () => ({ src: "https://example.com/x.png" }),
      resolveLink({ target }, { node }) {
        requests.push(target);
        titles.push(node.siteTitle?.name);
        return { href: "/target" };
      },
    };
    const root = document.createElement("div");
    root.innerHTML = renderViewWithConfig("#REDIRECT [[帮助:foo%23X]]", ZH_CONFIG, {}, options);
    expect(root.querySelector("a")?.title).toBe("Help:Foo");
    root.innerHTML = renderViewWithConfig(
      "[[File:A.png|link=帮助:f<!--x-->oo%23X]]\n<gallery>B.png|link=help:foo</gallery>",
      ZH_CONFIG,
      {},
      options,
    );
    expect([...root.querySelectorAll("a")].map((a) => a.title)).toEqual(["Help:Foo", "Help:Foo"]);
    expect(requests).toEqual(["帮助:foo%23X", "帮助:foo#X", "help:foo"]);
    expect(titles).toEqual(["Help:Foo", "Help:Foo", "Help:Foo"]);
    const invalid = renderView("[[File:A.png|link=Help::foo]] [[Help::foo]]", {}, options);
    expect(invalid).toContain("link=Help::foo");
    expect(invalid).toContain("[[Help::foo]]");
    expect(requests.at(-1)).toBe("File:A.png");
    expect(titles.at(-1)).toBeUndefined();
  });

  it.each([
    ["other", "other", undefined],
    [":帮助:foo%23new", "帮助:foo#new", "Help:Foo"],
    ["https://example.com/", "https://example.com/", undefined],
    ["", undefined, undefined],
    [undefined, "File:A.png", undefined],
  ])(
    "keeps the working file title in sync when a plugin sets link to %j",
    (value, target, title) => {
      const parsed = createWikiparser({ config: ZH_CONFIG }).parse(
        "[[File:A.png|link=old|link=帮助:foo|alt=A]]",
      );
      const calls: [string, string | undefined][] = [];
      const prepared = prepareWikitext(parsed, {
        wikitextPlugins: [
          () => (tree: WikitextRoot) => {
            const node = firstFile(tree);
            if (value === undefined) Object.assign(node, { parameters: [] });
            else Object.assign(node.parameters[1]!, { value });
          },
        ],
        resolveImage(_, { node }) {
          calls.push(["image", node.siteTitle?.name]);
          return { src: "https://example.com/x.png" };
        },
        resolveLink(request, { node }) {
          calls.push([request.target, node.siteTitle?.name]);
          return { href: "/target" };
        },
      });
      expect(calls).toEqual([["image", title], ...(target ? [[target, title]] : [])]);
      expect(firstFile(prepared.ast).siteTitle?.name).toBe(title);
      expect(firstFile(parsed.ast).siteTitle?.name).toBe("Help:Foo");
    },
  );

  it("discards the original self-link decision when a plugin changes the page", () => {
    const html = renderViewWithConfig(
      "[[demo]]",
      createMediaWikiConfig({ contentLanguage: "en" }),
      {},
      {
        wikitextPlugins: [
          () => (tree: WikitextRoot) => {
            const link = flattenNodes(tree).find((node) => node.type === "link")!;
            Object.assign(link, { target: "other", page: "other" });
          },
        ],
        resolveLink({ target }, { node }) {
          expect(node.siteTitle).toBeUndefined();
          return { href: "/" + (node.siteTitle?.name ?? target) };
        },
      },
    );
    expect(html).toContain('href="/other"');
    expect(html).toContain('title="Other"');
  });
});
