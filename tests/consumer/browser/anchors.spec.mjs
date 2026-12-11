import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseWikitext } from "../../../dist/parse.js";
import { prepareWikitext } from "../../../dist/hast.js";
import { WikitextView } from "../../../dist/view.js";

test("@consumer heading links navigate to HTML5 and legacy anchors in separate instances", async ({
  page,
}) => {
  const titles = ["A & B", "A#B", "%41", "中文 标题", "😀 ~ ? /"];
  const snapshot = prepareWikitext(
    parseWikitext(["__TOC__", ...titles.map((title) => `== ${title} ==`)].join("\n")),
  );
  const prefixes = ["one-", "two-"];
  const body = prefixes
    .map((idPrefix) => renderToStaticMarkup(createElement(WikitextView, { snapshot, idPrefix })))
    .join("");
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
  await expect(page.locator(":target + .mw-headline")).toHaveText("A#B");
});
