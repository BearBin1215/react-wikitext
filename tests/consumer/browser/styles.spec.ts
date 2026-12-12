import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

function stylesheet(entry = "styles.css"): string {
  return readFileSync(resolve("dist", entry), "utf8");
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("requestfailed", (request) => errors.push(request.url()));
  return errors;
}

function fixture(): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><style>${stylesheet()}</style></head>
  <body>
    <div class="wikitext-view wikitext-theme">
      <span id="accent" style="color: var(--wikitext-accent)"></span>
      <details class="wikitext-magic-word wikitext-magic-word--block" id="magic">
        <summary class="wikitext-template__summary">Parser function not evaluated: if</summary>
      </details>
      <div class="redirectMsg">
        <ul class="redirectText">
          <li><a id="redirect" href="#target">Target</a></li>
        </ul>
      </div>
      <section class="wikitext-table--degraded">
        <pre class="wikitext-unknown__source" id="degraded-source">source</pre>
      </section>
      <figure typeof="mw:File/Thumb" id="ltr-figure">
        <a class="mw-file-description" href="#target"><img class="mw-file-element" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10" alt="" /></a>
        <figcaption>Caption</figcaption>
      </figure>
    </div>
    <div class="wikitext-view wikitext-theme" dir="rtl">
      <figure typeof="mw:File/Thumb" class="mw-halign-right" id="rtl-figure">
        <a class="mw-file-description" href="#target"><img class="mw-file-element" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10" alt="" /></a>
        <figcaption>Caption</figcaption>
      </figure>
    </div>
  </body>
</html>`;
}

test.describe("@consumer styles", () => {
  test("styles only library interfaces with the components entry", async ({ page }) => {
    const article = `<p>Paragraph <code>code</code></p><ul><li>Item</li></ul><pre>source</pre>
      <table class="wikitable"><tbody><tr><td>Cell</td></tr></tbody></table>
      <a class="external" href="#target">External</a>
      <sup class="reference"><a href="#note">[1]</a></sup>
      <div class="mw-references-columns"><ol class="references"><li>Note</li></ol></div>
      <div class="toc"><ul><li>Contents</li></ul></div>
      <div class="catlinks">Category</div>
      <figure typeof="mw:File/Thumb"><span>Image</span><figcaption>Caption</figcaption></figure>
      `;
    const ui = `<details class="wikitext-template" open>
        <summary class="wikitext-template__summary">Template</summary>
        <ul class="wikitext-template__params"><li class="wikitext-template__param">Value</li></ul>
      </details>
      <span class="wikitext-template wikitext-template--inline">Inline template</span>
      <figure class="wikitext-file--placeholder"><figcaption>Missing file</figcaption></figure>
      <div class="wikitext-gallery"><figure class="wikitext-gallery__item wikitext-gallery__item--media">
        <img class="wikitext-gallery__image" alt="" /><figcaption class="wikitext-gallery__caption">Gallery</figcaption>
      </figure></div>
      <pre class="wikitext-ext-code"><code>first line\nsecond line</code></pre>
      <section class="wikitext-unknown--block"><pre class="wikitext-unknown__source">Unknown source</pre></section>
      <section class="wikitext-render-error"><pre class="wikitext-render-error__source">Error source</pre></section>`;
    await page.setContent(`<html lang="en"><head><style>
      .host { color: rgb(10, 20, 30); font-size: 18px; line-height: 1.5; }
      ul { list-style: none; }
    </style></head><body>
      <div id="host" class="host mw-parser-output">${article}${ui}</div>
      <div id="ui" class="host wikitext-view wikitext-ui"><article>${article}</article>${ui}</div>
    </body></html>`);
    const inspect = () =>
      page.locator("#host, #ui, #host *, #ui article *").evaluateAll((elements) =>
        elements.map((element) => {
          const style = getComputedStyle(element);
          return [
            style.color,
            style.display,
            style.fontSize,
            style.lineHeight,
            style.margin,
            style.padding,
            style.border,
            style.whiteSpace,
            style.columnWidth,
            style.listStyleType,
          ];
        }),
      );
    const before = await inspect();
    await page.addStyleTag({ content: stylesheet("components.css") });
    expect(await inspect()).toEqual(before);
    await expect(page.locator("#ui details")).toHaveCSS("border-top-style", "solid");
    await expect(page.locator("#ui .wikitext-template--inline")).toHaveCSS(
      "display",
      "inline-block",
    );
    await expect(page.locator("#ui .wikitext-template__params")).toHaveCSS(
      "list-style-type",
      "disc",
    );
    await expect(page.locator("#ui .wikitext-file--placeholder")).toHaveCSS(
      "border-top-style",
      "dashed",
    );
    await expect(page.locator("#ui .wikitext-gallery")).toHaveCSS("display", "grid");
    await expect(page.locator("#ui .wikitext-gallery__image")).toHaveCSS("border-top-width", "1px");
    await Promise.all(
      [".wikitext-ext-code", ".wikitext-unknown__source", ".wikitext-render-error__source"].flatMap(
        (selector) => {
          const element = page.locator(`#ui ${selector}`);
          return [
            expect(element).toHaveCSS("white-space", "pre-wrap"),
            expect(element).toHaveCSS("overflow", "auto"),
          ];
        },
      ),
    );
    await expect(page.locator("#ui .wikitext-ext-code code")).toHaveCSS("border-top-width", "0px");
    await page.locator("#ui").evaluate((element) => {
      element.classList.remove("wikitext-ui");
      element.parentElement?.classList.add("wikitext-ui");
    });
    await expect(page.locator("#ui .wikitext-gallery")).toHaveCSS("display", "grid");
  });

  test("allows simple host selectors to override nested theme rules", async ({ page }) => {
    await page.setContent(`<html lang="en"><head><style>
      .article td { padding: 13px; }
      .article img { vertical-align: top; }
    </style><style>${stylesheet()}</style><style>
      .caption { font-size: 20px; }
      .label { color: rgb(1, 2, 3); }
      .params { padding: 9px; }
      .article a::after { width: 19px; }
    </style></head><body><div class="wikitext-theme article">
      <table class="wikitable"><tbody><tr><td>Cell</td></tr></tbody></table>
      <figure typeof="mw:File/Thumb"><img class="mw-file-element" alt="" /><figcaption class="caption">Caption</figcaption></figure>
      <div class="toc"><div class="toctitle"><label class="toctogglelabel label">Contents</label></div></div>
      <details class="wikitext-template" open><ul class="wikitext-template__params params"><li>Value</li></ul></details>
      <a href="#target" class="external">External</a>
    </div></body></html>`);
    await expect(page.locator("td")).toHaveCSS("padding", "13px");
    await expect(page.locator("img")).toHaveCSS("vertical-align", "top");
    await expect(page.locator("figcaption")).toHaveCSS("font-size", "20px");
    await expect(page.locator("label")).toHaveCSS("color", "rgb(1, 2, 3)");
    await expect(page.locator("ul")).toHaveCSS("padding", "9px");
    expect(
      await page.locator("a").evaluate((element) => getComputedStyle(element, "::after").width),
    ).toBe("19px");
  });

  for (const bundler of ["vite", "webpack"]) {
    test(`${bundler} loads the standalone components entry in production`, async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(`/${bundler}/components.html`);
      await expect(page.locator(".wikitext-view")).toHaveClass(/wikitext-ui/u);
      await expect(page.locator(".wikitext-template").first()).toHaveCSS(
        "border-top-style",
        "solid",
      );
      await expect(page.locator(".wikitext-gallery")).toHaveCSS("display", "grid");
      await expect(page.locator(".wikitext-ext-code")).toHaveCSS("white-space", "pre-wrap");
      await expect(page.locator(".wikitext-ext-code code")).toHaveCSS("border-top-width", "0px");
      await expect(page.locator(".wikitext-file--placeholder")).toHaveCSS(
        "border-top-style",
        "dashed",
      );
      await expect(page.locator(".host-copy")).toHaveCSS("margin-top", "16px");
      await expect(page.locator(".wikitable td")).toHaveCSS("border-top-width", "0px");
      expect(errors).toEqual([]);
    });

    test(`${bundler} respects reset, library and application layer order`, async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(`/${bundler}/layers.html`);
      await expect(page.locator(".host-copy")).toHaveCSS("margin", "17px");
      await expect(page.locator(".host-copy")).toHaveCSS("color", "rgb(1, 2, 3)");
      await expect(page.locator(".wikitext-gallery")).toHaveCSS("display", "grid");
      await expect(page.locator(".wikitext-file--placeholder")).toHaveCSS(
        "border-top-style",
        "dashed",
      );
      await expect(page.locator(".wikitext-gallery__caption")).toHaveCSS("font-size", "20px");
      await expect(page.locator(".wikitable td")).toHaveCSS("border-top-width", "1px");
      expect(errors).toEqual([]);
    });
  }

  test("keeps fixed block, redirect, degraded-source and RTL styles", async ({ page }) => {
    await page.setContent(fixture(), { waitUntil: "load" });

    const magic = page.locator("#magic");
    await expect(magic).toHaveCSS("display", "block");
    await expect(magic).toHaveCSS("border-top-style", "solid");

    const accent = await page
      .locator("#accent")
      .evaluate((element) => getComputedStyle(element).color);
    const redirect = page.locator("#redirect");
    await expect(redirect).toHaveCSS("color", accent);
    await expect(redirect).toHaveCSS("text-decoration-line", "none");
    await redirect.hover();
    await expect(redirect).toHaveCSS("text-decoration-line", "underline");

    const source = page.locator("#degraded-source");
    await expect(source).toHaveCSS("white-space", "pre-wrap");
    await expect(source).toHaveCSS("overflow", "auto");

    await expect(page.locator("#ltr-figure")).toHaveCSS("float", "right");
    await expect(page.locator("#rtl-figure")).toHaveCSS("float", "left");
  });

  test("applies the theme only inside an opted-in container", async ({ page }) => {
    const article = `<p>Paragraph</p><ul><li>Item</li></ul>
      <table class="wikitable"><tbody><tr><td>Cell</td></tr></tbody></table>
      <sup class="reference"><a href="#note">[1]</a></sup>
      <div class="mw-references-wrap mw-references-columns"><ol class="references"><li id="note"><span class="mw-cite-backlink"><a href="#ref">↑</a></span> Note</li></ol></div>
      <div class="toc wikitext-toc--columns-2"><ul><li>A<ul><li>B</li></ul></li></ul></div>
      <div class="catlinks"><ul><li>Category</li></ul></div>`;
    await page.setContent(`<html lang="en"><body>
      <div id="host" class="mw-parser-output">${article}</div>
      <div id="plain" class="wikitext-view">${article}</div>
      <div id="themed" class="wikitext-view wikitext-theme">${article}</div>
    </body></html>`);
    const inspect = () =>
      page.locator("#host, #plain").evaluateAll((roots) =>
        roots.map((root) =>
          Array.from(root.querySelectorAll("*"), (element) => {
            const style = getComputedStyle(element);
            return [
              style.color,
              style.display,
              style.margin,
              style.padding,
              style.border,
              style.columnWidth,
              style.columnCount,
              style.listStyleType,
              style.userSelect,
            ];
          }),
        ),
      );
    const before = await inspect();
    await page.addStyleTag({ content: stylesheet() });
    expect(await inspect()).toEqual(before);
    await expect(page.locator("#themed table")).toHaveCSS("border-collapse", "collapse");
    await expect(page.locator("#themed .mw-references-columns")).toHaveCSS("column-width", "480px");
    await expect(page.locator("#themed .toc > ul")).toHaveCSS("column-count", "2");
    await expect(page.locator("#themed .toc ul ul")).toHaveCSS("column-count", "auto");
    await page.addStyleTag({ content: ".wikitext-theme p { margin: 11px; color: rgb(1, 2, 3); }" });
    await expect(page.locator("#themed p")).toHaveCSS("margin", "11px");
    await expect(page.locator("#themed p")).toHaveCSS("color", "rgb(1, 2, 3)");
  });
});
