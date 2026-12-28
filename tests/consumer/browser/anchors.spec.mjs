import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { parseWikitext } from "../../../dist/parse.js";
import { prepareWikitext, serializeWikitextRenderSnapshot } from "../../../dist/hast.js";
import { toPlainText } from "../../../dist/query.js";
import { WikitextView } from "../../../dist/view.js";
import { collectErrors } from "./errors.ts";

const prefixes = ["one-", "two-"];

function renderViews(snapshot) {
  return prefixes
    .map((idPrefix) => renderToStaticMarkup(createElement(WikitextView, { snapshot, idPrefix })))
    .join("");
}

for (const bundler of ["vite", "webpack"]) {
  test(
    "@consumer " + bundler + " hydrates links across headings and table cells",
    async ({ page }) => {
      const errors = collectErrors(page);
      const source =
        "https://a__TOC__https://b.org\n=== [[A|Heading ===\nBody]]\n{|\n| [[B|Cell || https://example.org]]\n|}\n" +
        "== Heading ==\n== Body ==\n== Cell ==";
      const snapshot = prepareWikitext(parseWikitext(source), {
        headingIdStrategy: "mediawiki",
        resolveLink: ({ target }, { node }) => ({
          href:
            target === "https://a"
              ? "#Heading"
              : target === "https://b.org"
                ? "#Body"
                : "#" + toPlainText(node),
        }),
      });
      expect(snapshot.headings.map((heading) => heading.id)).toEqual(["Heading", "Body", "Cell"]);
      const html = renderToString(createElement(WikitextView, { snapshot }));
      const url = "/view-" + bundler + "/";
      await page.addInitScript((data) => {
        globalThis.hydrationSnapshot = data;
      }, serializeWikitextRenderSnapshot(snapshot));
      await page.route(url, async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
          '<div id="root"></div>',
          () => '<div id="root">' + html + "</div>",
        );
        await route.fulfill({ response, body });
      });
      await page.goto(url);
      await page.waitForFunction(() => typeof globalThis.reusedServerNodes === "boolean");
      expect(await page.evaluate(() => globalThis.reusedServerNodes)).toBe(true);

      const heading = page.locator(".wikitext-view > h3");
      await expect(heading).not.toHaveAttribute("id");
      await expect(page.locator(".toc a")).toHaveCount(3);
      const left = page.getByRole("link", { name: "https://a", exact: true });
      const right = page.getByRole("link", { name: "https://b.org", exact: true });
      await left.click();
      await expect(page.locator(":target")).toHaveAttribute("id", "Heading");
      await right.click();
      await expect(page.locator(":target")).toHaveAttribute("id", "Body");
      await expect(page.locator("td")).toHaveText(["Cell", "https://example.org"]);
      await expect(page.locator("td a")).toHaveText(["Cell"]);
      await heading.locator("a").click();
      await expect(page.locator(":target")).toHaveAttribute("id", "Heading");
      await page.locator("h3 + p > a").click();
      await expect(page.locator(":target")).toHaveAttribute("id", "Body");
      await page.locator("td a").click();
      await expect(page.locator(":target")).toHaveAttribute("id", "Cell");
      expect(errors).toEqual([]);
    },
  );
}

test("@consumer heading links navigate to HTML5 and legacy anchors in separate instances", async ({
  page,
}) => {
  const titles = ["A & B", "A#B", "%41", "中文 标题", "😀 ~ ? /"];
  const snapshot = prepareWikitext(
    parseWikitext(["__TOC__", ...titles.map((title) => `== ${title} ==`)].join("\n")),
  );
  const body = renderViews(snapshot);
  await page.goto("/health");
  await page.setContent(
    `<html lang="en"><body><a id="legacy" href="#one-A.23B">Legacy link</a>${body}</body></html>`,
  );

  for (const [viewIndex, prefix] of prefixes.entries()) {
    const view = page.locator(".wikitext-view").nth(viewIndex);
    /* oxlint-disable no-await-in-loop -- 每次点击都会改变同一页面的 :target，必须逐次检查。 */
    for (const [index, heading] of snapshot.headings.entries()) {
      await view.locator(".toc a").nth(index).click();
      await expect(page.locator(":target")).toHaveAttribute("id", `${prefix}${heading.id}`);
      await expect(page.locator(":target")).toHaveText(titles[index]);
    }
    /* oxlint-enable no-await-in-loop */
  }
  await page.locator("#legacy").click();
  await expect(page.locator(":target")).toHaveAttribute("id", "one-A.23B");
  await expect(page.locator("h2:has(> :target)")).toHaveText("A#B");
});

test("@consumer links, references, and page-less fragments navigate within the owning view", async ({
  page,
}) => {
  const snapshot = prepareWikitext(
    parseWikitext(
      "[https://example.org ext [[Target|inner]]<ref>note</ref> tail]\n[[#Heading|jump]]\n<references/>\n== Heading ==",
    ),
    {
      resolveLink: (request) =>
        request.kind === "internal" && request.target === "Target"
          ? { href: "/wiki/Target" }
          : undefined,
    },
  );
  const body = renderViews(snapshot);
  await page.goto("/health");
  await page.setContent(`<html lang="en"><body>${body}</body></html>`);
  await page.route("**/wiki/Target", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "target page" }),
  );

  /* oxlint-disable no-await-in-loop -- 每次点击都会改变当前文档中的 :target。 */
  for (const [index, prefix] of prefixes.entries()) {
    const view = page.locator(".wikitext-view").nth(index);
    await expect(view.locator("a a")).toHaveCount(0);
    await expect(view.locator("p a[href='https://example.org/']")).toHaveText("ext");
    await expect(view.locator("p a[href='/wiki/Target']")).toHaveText("inner");
    await expect(view.locator("sup.reference > a")).toHaveCount(1);
    await expect(view.locator("sup.reference")).toHaveText("[1]");
    await expect(view.locator("a sup.reference")).toHaveCount(0);
    await expect(view.locator("p a")).toHaveText(["ext", "inner", "[1]", "jump"]);

    await view.locator("a.mw-selflink-fragment").click();
    await expect(page.locator(":target")).toHaveAttribute("id", `${prefix}Heading`);
    await view.locator("sup.reference a").click();
    await expect(page.locator(":target")).toHaveAttribute("id", `${prefix}cite_note-1`);
    const supId = await view.locator("sup.reference").getAttribute("id");
    await view.locator(".mw-cite-backlink a").click();
    await expect(page.locator(":target")).toHaveAttribute("id", supId);
  }
  /* oxlint-enable no-await-in-loop */

  await page.locator(".wikitext-view").first().locator("a[href='/wiki/Target']").click();
  await expect(page).toHaveURL(/\/wiki\/Target$/u);
  await expect(page.locator("body")).toContainText("target page");
});

test("@consumer multiline footnotes keep list numbering and backlinks in their own view", async ({
  page,
}) => {
  const source =
    "__NOTOC__# A<ref>\n* x\n* y\n</ref>B\n<!--a\nb--># C\n<references/>\n;: A\n;; B : C";
  const snapshot = prepareWikitext(parseWikitext(source, { pageName: "Demo" }));
  await page.goto("/health");
  await page.setContent(`<html lang="en"><body>${renderViews(snapshot)}</body></html>`);
  /* oxlint-disable no-await-in-loop -- 每次点击都要先验证当前实例的 :target。 */
  for (const [index, prefix] of prefixes.entries()) {
    const view = page.locator(".wikitext-view").nth(index);
    await expect(view.locator(":scope > ol:not(.references)")).toHaveCount(1);
    await expect(view.locator(":scope > ol > li")).toHaveText(["A[1]B", "C"]);
    await expect(view.locator(":scope > dl > dt > dl > dd")).toHaveText("A");
    await expect(view.locator(":scope > dl > dt + dt")).toHaveText("B");
    await expect(view.locator(":scope > dl > dd")).toHaveText("C");
    const marker = view.locator(":scope > ol > li > sup.reference");
    await marker.locator("a").click();
    await expect(page.locator(":target")).toHaveAttribute("id", `${prefix}cite_note-1`);
    await expect(page.locator(":target .reference-text > ul > li")).toHaveText(["x", "y"]);
    await view.locator(".mw-cite-backlink a").click();
    await expect(marker).toHaveAttribute("id", `${prefix}cite_ref-1`);
    await expect(page.locator(":target")).toHaveAttribute("id", `${prefix}cite_ref-1`);
  }
  /* oxlint-enable no-await-in-loop */
});
