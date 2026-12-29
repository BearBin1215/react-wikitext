import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  flattenNodes,
  getSourceText,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
  toPlainText,
} from "react-wikitext/ast";
import { prepareWikitext, type WikitextLinkRequest } from "react-wikitext/hast";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { WikitextView } from "react-wikitext/view";
import { compileWikitext } from "../helpers/expand";
import { ZH_CONFIG } from "../helpers/configs";
import {
  MEDIAWIKI_COMPARE_OPTIONS,
  parse,
  renderView,
  renderViewWithConfig,
} from "../helpers/parse";

// 对照中文 MediaWiki 1.43.11 的 action=parse 正文和 action=expandtemplates 输出。
function paragraph(source: string) {
  const container = document.createElement("div");
  container.innerHTML = renderView(source, {}, MEDIAWIKI_COMPARE_OPTIONS);
  return container.querySelector("p")!;
}

function renderRoutes(source: string) {
  const container = document.createElement("div");
  const requests: WikitextLinkRequest[] = [];
  container.innerHTML = renderView(
    source,
    {},
    {
      resolveLink(request) {
        requests.push(request);
        return { href: "/route" };
      },
    },
  );
  return { container, requests };
}

describe("internal link targets", () => {
  it("keeps site title identity separate from routing and source spelling after restore", () => {
    const source = "[[help:foo]] [[帮助:f<!--x-->oo%23X]] [[/子页]]";
    const pageName = "User:Example";
    const { syntax } = parse(source, { pageName, config: ZH_CONFIG });
    expect(syntax!.children.filter((n) => n.type === "link").map((n) => n.props.name)).toEqual([
      "Help:Foo",
      "Help:Foo",
      "User:Example/子页",
    ]);
    const parsed = parse(source, { pageName, retainSyntax: false, config: ZH_CONFIG });
    const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(parsed));
    const calls: unknown[] = [];
    prepareWikitext(restored, {
      resolveLink({ target, page, fragment }, { document, node }) {
        calls.push([target, page, fragment, toPlainText(node), getSourceText(document, node)]);
        return null;
      },
    });
    expect(calls).toEqual([
      ["help:foo", "help:foo", undefined, "help:foo", "[[help:foo]]"],
      ["帮助:foo%23X", "帮助:foo", "X", "帮助:foo#X", "[[帮助:f<!--x-->oo%23X]]"],
      ["/子页", "/子页", undefined, "/子页", "[[/子页]]"],
    ]);
  });

  it.each(["(page does not exist)", "（页面不存在）"])(
    "keeps trailing text outside the default link with missing-page label %s",
    (pageDoesNotExist) => {
      const container = document.createElement("div");
      container.innerHTML = renderView(
        "[[cat]]s",
        {},
        {
          labels: { pageDoesNotExist },
          resolveLink: ({ target }) => ({ href: "/wiki/" + target, exists: false }),
        },
      );
      const link = container.querySelector("a")!;
      expect(link.getAttribute("href")).toBe("/wiki/cat");
      expect(link.title).toBe("Cat " + pageDoesNotExist);
      expect(link.textContent).toBe("cat");
      expect(link.nextSibling?.textContent).toBe("s");
    },
  );

  it("splits an encoded fragment without decoding the resolver's page or target", () => {
    const requests: unknown[] = [];
    const html = renderView(
      "[[A%20B%23C%20D]] [[%23x]]",
      {},
      {
        resolveLink(request) {
          requests.push(request);
          return request.page ? { href: "/custom" } : null;
        },
      },
    );
    expect(requests).toEqual([
      { kind: "internal", target: "A%20B%23C%20D", page: "A%20B", fragment: "C%20D" },
      { kind: "internal", target: "%23x", fragment: "x" },
    ]);
    expect(html).toContain('title="A B"');
    expect(html).toContain('href="/custom"');
    expect(html).not.toContain('href="#x"');
  });

  it.each([
    ["D%65mo%23x", "#x"],
    ["%23x#y", "#x#y"],
    ["#x%23y", "#x#y"],
    ["%23x%20y%", "#x_y%"],
    ["%23%2541", "#%2541"],
    ["Demo%26%2335%3BX", "#X"],
    ["D&%23101%3Bmo%23%26%2388%3B", "#X"],
    ["Demo#&#37;41", "#%2541"],
    ["Demo#%26%2337%3B41", "#%2541"],
    ["Demo#%&#52;1", "#%2541"],
  ])("uses the first fragment boundary and decodes %s once", (target, expected) => {
    const html = renderView("[[" + target + "]]");
    expect(html).toContain('href="' + expected + '"');
  });

  it.each([
    ["A&amp;B&#35;X", "A&B#X", "A&B", "X", "A&B#X"],
    ["A%26B%23X", "A%26B%23X", "A%26B", "X", "A&B#X"],
    ["A%20B%26amp%3BC%23D%20E", "A%20B&C%23D%20E", "A%20B&C", "D%20E", "A B&C#D E"],
    ["A%20B%23&#37;41", "A%20B%23%2541", "A%20B", "%2541", "A B#%41"],
    ["A%20B%23%&#52;1", "A%20B%23%2541", "A%20B", "%2541", "A B#%41"],
    ["A%26%23x42%3b%23X", "AB%23X", "AB", "X", "AB#X"],
    ["A%26<!--x-->%2366;{{T}}%23X", "AB{{T}}%23X", "AB{{T}}", "X", "AB{{T}}#X"],
    ["A%26%2366%3B%26%2335%3BX", "AB#X", "AB", "X", "AB#X"],
    ["A%26&amp;#35;X", "A%26&#35;X", "A%26&", "35;X", "A&&#35;X"],
    ["A&amp;#35;X", "A&#35;X", "A&", "35;X", "A&#35;X"],
    ["A%26amp%3B%2335%3BX", "A&%2335%3BX", "A&", "35%3BX", "A&#35;X"],
    ["A%23X%26unknown%3B", "A%23X%26unknown%3B", "A", "X%26unknown%3B", "A#X&unknown;"],
    ["A%23X%26amp%3Bamp%3B", "A%23X&amp%3B", "A", "X&amp%3B", "A#X&amp;"],
  ])(
    "decodes entities before routing %s and preserves unrelated escapes",
    (raw, target, page, fragment, label) => {
      for (const prefix of ["", "#REDIRECT "]) {
        const { container, requests } = renderRoutes(prefix + "[[" + raw + "]]");
        expect(requests).toEqual([{ kind: "internal", target, page, fragment }]);
        expect(container.querySelector("a")?.textContent).toBe(label);
      }
    },
  );

  it.each([
    ["[[A%26unknown%3B%23X]]", "[[A%26unknown%3B%23X]]"],
    ["[[A%26amp%3Bamp%3B]]", "[[A%26amp%3Bamp%3B]]"],
    ["[[A&unknown;#X|text]]", "[[A&unknown;#X|text]]"],
    ["[[A&amp;amp;]]", "[[A&amp;]]"],
    ["[[A%26中文%3B]]", "[[A%26中文%3B]]"],
    ["[[A%26%EF%BB%BF%3B]]", "[[A%26%EF%BB%BF%3B]]"],
  ])("rejects residual entities only in the page portion of %s", (source, expected) => {
    for (const prefix of ["", "#REDIRECT "]) {
      const { container, requests } = renderRoutes(prefix + source);
      expect(requests).toEqual([]);
      expect(container.querySelector("a")).toBeNull();
      expect(container.textContent).toBe((prefix ? "REDIRECT " : "") + expected);
    }
  });

  it.each([
    ["A%26%E1%A0%8E%3B", "A&_;"],
    ["A%26%E2%80%8E%3B", "A&;"],
  ])("normalizes %s for title validation only", (target, name) => {
    const source = "[[" + target + "]]";
    expect(parse(source).syntax!.children[0]?.props.name).toBe(name);
    const { requests } = renderRoutes(source);
    expect(requests).toEqual([{ kind: "internal", target, page: target }]);
  });

  it.each(["D%26%23101%3Bmo", "D%26#101%3Bmo", "D&%23101;mo", "D%26%23%31%30%31%3Bmo"])(
    "recognizes an encoded current-page title in %s",
    (raw) => {
      const source = "[[" + raw + "]]";
      expect(parse(source).syntax!.children[0]?.props.name).toBe("Demo");
      const link = paragraph(source).querySelector("a.selflink");
      expect(link?.textContent).toBe("Demo");
      expect(link?.hasAttribute("href")).toBe(false);
    },
  );

  it("handles long runs of spaces before a pipe-trick suffix or ordinary title text", () => {
    const spaces = " ".repeat(32_000);
    const body = paragraph("[[Page" + spaces + "abc|]] [[Page" + spaces + "(detail)|]]");
    expect(body.textContent).toBe("Page" + spaces + "abc Page");
  });

  it("decodes only complete entities in prose, labels and targets", () => {
    const body = paragraph("&amp &notit; &amp; [[A&amp|&amp x]]");
    expect(body.textContent).toBe("&amp &notit; & &amp x");
    expect(body.querySelector("a")?.getAttribute("href")).toBe("/wiki/A%26amp");
  });

  it.each(["[", "]]", "\n"])("ignores %j inside a target comment", (value) => {
    const source = "[[A<!--" + value + "-->B|label]]";
    const link = paragraph(source).querySelector("a");
    expect(link?.textContent).toBe("label");
    expect(link?.getAttribute("href")).toBe("/wiki/AB");
    expect(parse(source).syntax!.children[0]?.range).toEqual([0, source.length]);
  });

  it.each([
    ["[[A{B|label]]", "[[A{B|label]]"],
    ["[[A#x{|label]]", "[[A#x{|label]]"],
    ["[[A#x]|label]]", "[[A#x]|label]]"],
    ["[[A%5BB|label]]", "[[A%5BB|label]]"],
    ["[[A&#91;B|label]]", "[[A[B|label]]"],
    ["[[A&#124;B|label]]", "[[A|B|label]]"],
    ["[[A%09B|label]]", "[[A%09B|label]]"],
    ["[[A<b>B</b>|label]]", "[[AB|label]]"],
    ["[[::A]]", "[[::A]]"],
    ["[[A/../B]]", "[[A/../B]]"],
    ["[[ .. ]]", "[[ .. ]]"],
    ["[[A/.._]]", "[[A/.._]]"],
    ["[[:../A]]", "[[:../A]]"],
    ["[[A/.. #f]]", "[[A/.. #f]]"],
    ["[[A~~~B]]", "[[A~~~B]]"],
  ])("keeps the full visible text of an invalid target in %s", (source, expected) => {
    const body = paragraph(source);
    expect(body.querySelector("a")).toBeNull();
    expect(body.textContent).toBe(expected);
  });

  it.each(["A/.../B", "A~~B", "A%20B", "A#section", "A#x%5B", "A#x&#91;", "A#x&#124;", "A%23x%7C"])(
    "accepts the valid target %s",
    (target) => {
      expect(paragraph("[[" + target + "|label]]").querySelector("a")?.textContent).toBe("label");
    },
  );
});

describe("behavior switches in internal link targets", () => {
  const headings = "\n== A ==\n== B ==\n== C ==\n== D ==";

  it.each([
    ["[[A__TOC__B]]", "[[A", "B]]"],
    ["[[A__TOC__''B'']]", "[[A", "<i>B</i>]]"],
    ["[[A#X__TOC__Y|go]]", "[[A#X", "Y|go]]"],
    ["[[A__TO<!--x-->C__B|''label'']]", "[[A", "B|<i>label</i>]]"],
    ["[[File:A__TOC__B.png|thumb|caption]]", "[[File:A", "B.png|thumb|caption]]"],
    ["[[Category:A__TOC__B]]", "[[Category:A", "B]]"],
  ])("breaks %s at the first explicit TOC without routing it", (source, before, after) => {
    const { container, requests } = renderRoutes(source + "\n== H ==");
    expect(requests).toEqual([]);
    expect(container.querySelector("p + .toc + p")?.innerHTML).toBe(after);
    expect(container.querySelector("p")?.innerHTML).toBe(before);
  });

  it.each([
    "<!--__TOC__-->",
    "<nowiki>__TOC__</nowiki>",
    '<span title="__TOC__">text</span>',
    "<includeonly>__TOC__</includeonly>",
    "{{T|__TOC__}}",
    "{{{T|__TOC__}}}",
  ])("keeps the first page boundary after %s", (prefix) => {
    const { requests, container } = renderRoutes(
      prefix + "[[A__TOC__https://example.org]]\n== H ==",
    );
    expect(requests).toEqual([{ kind: "bareExternal", target: "https://example.org" }]);
    expect(container.querySelector(".toc + p > a")?.textContent).toBe("https://example.org");
  });

  it.each([
    ['{| title="__TOC__"\n| [[A__TOC__https://e.org]]\n|}', "https://e.org"],
    ['{|\n|\n{| title="__TOC__"\n| z\n|}\n|}\n[[A__TOC__https://e.org]]', "https://e.org"],
    ['{|\n|\n{|\n| title="__TOC__" | z\n|}\n|}\n[[A__TOC__https://e.org]]', "https://e.org"],
    ["{{#unknown:__TOC__}} [[A__TOC__B]]", "AB"],
    ["[[A{{#unknown:__TOC__}}<span>]] [[C__TOC__D]]", "CD"],
  ])("uses the first active switch in %s", (source, target) => {
    const { requests, container } = renderRoutes(source + "\n== H ==");
    expect(requests.map((request) => request.target)).toEqual([target]);
    expect(container.querySelectorAll(".toc")).toHaveLength(1);
    if (source.startsWith("{|"))
      expect(container.querySelector('[title="__TOC__"]')).not.toBeNull();
  });

  it.each([
    "[[X{{#unknown:__TOC__}}Y]]",
    "== [[X{{#unknown:__TOC__}}Y]] ==",
    "{|\n| [[X{{#unknown:__TOC__}}Y]]\n|}",
  ])("resolves protected targets inside %s before reading the next link", (prefix) => {
    const { requests, container } = renderRoutes(prefix + "\n[[A__TOC__https://e.org]]\n== H ==");
    expect(requests.map(({ kind, target }) => [kind, target])).toEqual([
      ["internal", "X{{#unknown:__TOC__}}Y"],
      ["bareExternal", "https://e.org"],
    ]);
    expect(container.querySelector(".toc + p > a")?.textContent).toBe("https://e.org");
  });

  it.each([
    "[[Category:A|x__TOC__y]]",
    "[[File:Example.png|alt=x__TOC__y]]",
    "[[File:Example.png|alt=[[X|x__TOC__y]]]]",
    "[[File:Example.png|alt=x__TOC__y|thumb|__TOC__]]",
  ])("reserves the hidden TOC in %s across snapshot restoration", (prefix) => {
    const source = prefix + " [[C__TOC__D]]" + headings;
    const parsed = parse(source, { retainSyntax: false });
    const restored = restoreWikitextSnapshot(serializeWikitextSnapshot(parsed));
    const owner = flattenNodes(restored.ast).find(
      (n) => n.type === "category" || n.type === "file",
    );
    expect(owner).toMatchObject({ hiddenToc: true });
    if (owner?.type === "category") expect(owner.sortKey).toBe("xy");
    else expect(owner?.parameters[0]?.value).toBe("xy");
    const targets: string[] = [];
    const prepared = prepareWikitext(restored, {
      resolveLink({ target }) {
        targets.push(target);
        return { href: "/route" };
      },
    });
    expect(targets.filter((target) => target === "CD")).toHaveLength(1);
    expect(prepared.headings).toHaveLength(4);
    expect(renderToStaticMarkup(createElement(WikitextView, { snapshot: prepared }))).not.toContain(
      'class="toc"',
    );
  });

  it.each([
    ["x__TOC__y|link=A[B", "link=A[B", true],
    ["link=A[B|x__TOC__y", "xy", undefined],
    ["caption=x__TOC__y|link=A[B", "xy", undefined],
    ["caption=first|x__TOC__y", "first", true],
  ] as const)("only renders the selected file caption in %s", (options, caption, hidden) => {
    const parsed = parse("[[File:Example.png|thumb|" + options + "]]");
    const file = flattenNodes(parsed.ast).find((node) => node.type === "file")!;
    expect(file.children.map(toPlainText).join("")).toBe(caption);
    expect(file.hiddenToc).toBe(hidden);
  });

  it.each([
    ["[[A__NOTOC__B]]", headings, "AB", "AB", false],
    ["[[A_<!--x-->_NOTOC_<!--y-->_B]]", headings, "AB", "AB", false],
    ["[[A__NOTOC__{{T}}B%23X]]", headings, "A{{T}}B%23X", "A{{T}}B#X", false],
    ["[[{{T}}%2__NOTOC__3X{{U}}]]", headings, "{{T}}%23X{{U}}", "{{T}}#X{{U}}", false],
    ["[[A__FORCETOC__B#X|label]]", "\n== H ==", "AB#X", "label", true],
    ["[[A#X__NOTOC__Y]]", headings, "A#XY", "A#XY", false],
    ["[[A%2__NOTOC__3X]]", headings, "A%23X", "A#X", false],
    ["[[A&am__NOTOC__p;B]]", headings, "A&B", "A&B", false],
    ["[[A%5F%5FNOTOC%5F%5FB]]", headings, "A%5F%5FNOTOC%5F%5FB", "A__NOTOC__B", true],
    ["[[A{{T|__NOTOC__}}B]]", headings, "A{{T|__NOTOC__}}B", "A{{T|__NOTOC__}}B", true],
    ["[[A__TOC__B]] [[C__TOC__D]]", "\n== H ==", "CD", "CD", true],
    ["__TOC__ [[A__TOC__B]]", "\n== H ==", "AB", "AB", true],
  ] as const)(
    "routes %s once and respects the document TOC",
    (source, tail, target, text, show) => {
      const { container, requests } = renderRoutes(source + tail);
      expect(requests.map((request) => request.target)).toEqual([target]);
      expect(container.querySelector('a[href="/route"]')?.textContent).toBe(text);
      expect(container.querySelectorAll(".toc")).toHaveLength(show ? 1 : 0);
    },
  );

  it.each([
    ["[[Category:A__NOTOC__B]]", "Category:AB"],
    ["[[File:A__NOTOC__B.png|thumb|caption]]", "File:AB.png"],
  ])("keeps the switch in %s out of the target and active on the page", (source, target) => {
    const { container, requests } = renderRoutes(source + headings);
    expect(requests.map((request) => request.target)).toContain(target);
    expect(container.querySelector(".toc")).toBeNull();
  });

  it("uses the configured switch names and preserves unregistered spellings", () => {
    const config = createMediaWikiConfig({
      doubleUnderscore: [["hide"], ["Place"], { hide: "notoc" }, { Place: "toc" }],
    });
    const container = document.createElement("div");
    container.innerHTML = renderViewWithConfig(
      "[[A__HIDE__B]] [[A__NOTOC__B]] [[A__place__B]]" + headings,
      config,
      {},
      MEDIAWIKI_COMPARE_OPTIONS,
    );
    expect(container.querySelector(".toc")).toBeNull();
    expect(Array.from(container.querySelectorAll("p a"), (node) => node.textContent)).toEqual([
      "AB",
      "A__NOTOC__B",
      "A__place__B",
    ]);
    container.innerHTML = renderViewWithConfig(
      "[[A__Place__B]]\n== H ==",
      config,
      {},
      MEDIAWIKI_COMPARE_OPTIONS,
    );
    expect(container.querySelector("p + .toc + p")?.textContent).toBe("B]]");
  });

  it.each([
    ["<poem>[[A__TOC__B]] [[C__TOC__D]]</poem>", ".poem"],
    ["<ref>[[A__TOC__B]] [[C__TOC__D]]</ref><references/>", ".references > li"],
    [
      '<ref name="x"/><references><ref name="x">[[A__TOC__B]] [[C__TOC__D]]</ref></references>',
      ".references > li",
    ],
  ])("splits only the first target in the scope of %s", (source, selector) => {
    const { container, requests } = renderRoutes(source + "\n== H ==");
    expect(requests.map((request) => request.target)).toEqual(["CD"]);
    expect(container.querySelector(selector + " .toc a")?.getAttribute("href")).toBe("#H");
    const body = container.querySelector(selector)!;
    body.querySelector(".toc")!.remove();
    body.querySelector(".mw-cite-backlink")?.remove();
    expect(body.textContent?.trim()).toBe("[[AB]] CD");
  });

  it("reads switches only from the selected note of a repeated named reference", () => {
    const first = '<ref name="x">[[A__NOTOC__B]]</ref>';
    const repeated = '<ref name="x">__TOC__</ref>';
    const { requests, container } = renderRoutes(first + repeated + "<references/>" + headings);
    expect(requests.map((request) => request.target)).toEqual(["AB"]);
    expect(container.querySelector(".toc")).toBeNull();
  });

  it("keeps explicit TOC boundaries independent in the page, poem and reference", () => {
    const source = "[[P__TOC__Q]]<poem>[[A__TOC__B]]</poem><ref>[[C__TOC__D]]</ref>";
    const { container, requests } = renderRoutes(source + "\n== H ==");
    expect(requests).toEqual([]);
    expect(container.querySelectorAll(".toc")).toHaveLength(1);
    expect(container.querySelector(".poem .toc")).not.toBeNull();
    expect(
      Array.from(container.querySelectorAll(".wikitext-view > p"), (p) => p.textContent),
    ).toEqual(["[[P", "Q]]", "[1]"]);
  });

  it("keeps switch spellings literal in redirect targets", () => {
    const target = "A__TOC__B#{{T}}";
    const { requests } = renderRoutes("#REDIRECT [[" + target + "]]");
    expect(requests).toEqual([{ kind: "internal", target, page: "A__TOC__B", fragment: "{{T}}" }]);
  });
});

describe("external links wrapped in literal brackets", () => {
  it.each([
    ["http__NOTOC__s://example.org", "https://example.org"],
    ["__NOTOC__//example.org", "//example.org"],
    ["https://exa__NO<!--x-->TOC__mple.org", "https://example.org"],
    ["http<!--x-->s://example.org", "https://example.org"],
    ["https://exa<!--x-->mple.org", "https://example.org"],
  ])("recognizes the visible URL in %s without sending an internal route", (raw, target) => {
    const source = "[[" + raw + " label]]";
    const { container, requests } = renderRoutes(source + "\n== A ==\n== B ==\n== C ==\n== D ==");
    expect(requests).toEqual([{ kind: "external", target }]);
    expect(container.querySelector("p")?.textContent).toBe("[label]");
    expect(container.querySelectorAll(".toc")).toHaveLength(raw.includes("__") ? 0 : 1);
    expect(parse(source).syntax!.children[1]?.children[0]?.range).toEqual([2, raw.length + 2]);
  });

  it.each(["%68ttps://example.org", "https%3A//example.org", "%2F%2Fexample.org", "https://"])(
    "keeps an encoded protocol or empty address literal in %s",
    (url) => {
      const source = "[[" + url + "]]";
      const { container, requests } = renderRoutes(source);
      expect(requests).toEqual([]);
      expect(container.querySelector("p")?.textContent).toBe(source);
    },
  );

  it("does not join a protocol across the first explicit TOC", () => {
    const { container, requests } = renderRoutes("[[htt__TOC__ps://example.org]]\n== H ==");
    expect(requests).toEqual([]);
    expect(container.querySelector("p + .toc + p")?.textContent).toBe("ps://example.org]]");
  });

  it("routes only the URL prefix and keeps the rest of the label clickable", () => {
    const { requests, container } = renderRoutes("[[https://exa__TOC__mple.org label]]\n== H ==");
    expect(requests).toEqual([{ kind: "external", target: "https://exa" }]);
    expect(container.querySelector("p")?.textContent).toBe("[");
    const right = container.querySelector(".toc + p")!;
    expect(right.textContent).toBe("mple.org label]");
    expect(right.querySelector('a[href="/route"]')?.textContent).toBe("mple.org label");
  });

  it("routes bare URLs independently when a template forms the boundary", async () => {
    const source = "https://a__TOC__https://b.org\n== H ==";
    const { snapshot, status } = await compileWikitext("https://a__T{{T}}org\n== H ==", {
      templates: { "Template:T": "OC__https://b." },
    });
    expect(status).toBe("complete");
    expect(snapshot.source).toBe(source);
    for (const parsed of [snapshot, parse(source)]) {
      const routes: unknown[] = [];
      prepareWikitext(parsed, {
        resolveLink(request, { document, node }) {
          routes.push([request.kind, request.target, getSourceText(document, node)]);
          return null;
        },
      });
      expect(routes).toEqual([
        ["bareExternal", "https://a", "https://a"],
        ["bareExternal", "https://b.org", "https://b.org"],
      ]);
    }
  });

  it.each(["https://example.org", "//example.org"])(
    "keeps the unmatched brackets around the link to %s",
    (url) => {
      const body = paragraph("[[" + url + " label]]");
      expect(body.textContent).toBe("[label]");
      expect(body.querySelector("a.external")?.textContent).toBe("label");
    },
  );

  it("keeps both brackets paired while separating template arguments", async () => {
    const result = await compileWikitext("{{#if:|[[https://example.org|bad]]|ok}}");
    expect(result.snapshot.source).toBe("ok");
    expect(result.status).toBe("complete");
  });
});
