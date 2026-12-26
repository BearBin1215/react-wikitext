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
  ])("uses the first fragment boundary and decodes %s once", (target, expected) => {
    const html = renderView("[[" + target + "]]");
    expect(html).toContain('href="' + expected + '"');
  });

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
