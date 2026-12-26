import { describe, expect, it } from "vitest";
import { compileWikitext } from "../helpers/expand";
import { MEDIAWIKI_COMPARE_OPTIONS, parse, renderView } from "../helpers/parse";

// 对照中文 MediaWiki 1.43.11 的 action=parse 正文和 action=expandtemplates 输出。
function paragraph(source: string) {
  const container = document.createElement("div");
  container.innerHTML = renderView(source, {}, MEDIAWIKI_COMPARE_OPTIONS);
  return container.querySelector("p")!;
}

describe("internal link targets", () => {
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
    ["A%26unknown%3B%23X", "A%26unknown%3B%23X", "A%26unknown%3B", "X", "A&unknown;#X"],
  ])(
    "decodes entities before routing %s and preserves unrelated escapes",
    (raw, target, page, fragment, label) => {
      for (const prefix of ["", "#REDIRECT "]) {
        const requests: unknown[] = [];
        const container = document.createElement("div");
        container.innerHTML = renderView(
          prefix + "[[" + raw + "]]",
          {},
          {
            resolveLink(request) {
              requests.push(request);
              return { href: "/custom" };
            },
          },
        );
        expect(requests).toEqual([{ kind: "internal", target, page, fragment }]);
        expect(container.querySelector("a")?.textContent).toBe(label);
      }
    },
  );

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

describe("external links wrapped in literal brackets", () => {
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
