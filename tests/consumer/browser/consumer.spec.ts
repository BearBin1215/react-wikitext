import { expect, test, type Page } from "@playwright/test";
import packageJson from "react-wikitext/package.json" with { type: "json" };
import { collectErrors } from "./errors";

async function readResult(page: Page) {
  const handle = await page.waitForFunction(
    () => (globalThis as { consumerResult?: Record<string, unknown> }).consumerResult,
    undefined,
    { timeout: 30_000 },
  );
  const result = await handle.jsonValue();
  if (!result || result.type === "error") throw new Error(String(result?.message));
  return result;
}

async function expectArticle(page: Page): Promise<void> {
  await expect(page.locator(".wikitext-theme")).toHaveCSS("display", "flow-root");
  await expect(page.locator("h2")).toHaveText("Head");
  await expect(page.locator(".optional-paragraphs > p")).toHaveText(["First", "Second"]);
  await expect(page.locator(".optional-list > li")).toHaveText(["OuterInner oneInner two", "Last"]);
  await expect(page.locator(".optional-list > li > ul > li")).toHaveText([
    "Inner one",
    "Inner two",
  ]);
  await expect(page.locator(".optional-table > tbody > tr")).toHaveCount(2);
  await expect(page.locator(".optional-table th")).toHaveText(["One", "Two"]);
  await expect(page.locator(".optional-table td")).toHaveText(["First", "Second"]);
  await expect(page.locator(".optional-table-lines td > p")).toHaveText("Middle");
  await expectTableCaptions(page);
  await expectReferenceSpacing(page);
}

async function expectReferenceSpacing(page: Page): Promise<void> {
  await expect(page.locator("h3")).toHaveText("Empty references");
  const paragraph = page.locator(".mw-heading3 + p");
  await expect(paragraph).toHaveText("Text after empty references");
  await expect(paragraph.locator(":scope > br:first-child")).toHaveCount(1);
  await expect(page.locator(".mw-heading3 ~ p")).toHaveCount(1);
}

async function expectTableCaptions(page: Page): Promise<void> {
  const table = page.locator("dl > dd > dl > dd > table.caption-order");
  await expect(table.locator("caption > ul > li")).toContainText("Caption item");
  await expect(table.getByRole("cell", { name: "Tail" }).locator("p > br")).toHaveCount(1);
  expect(
    await table.locator(":scope > *").evaluateAll((nodes) => nodes.map((node) => node.localName)),
  ).toEqual(["tbody", "caption", "tbody", "caption", "tbody"]);
  await expect(table.locator("tr")).toHaveCount(3);
  await expect(table.locator(".caption-before")).toHaveCount(1);
  await expect(table.locator("sup.reference")).toHaveText([
    "[caption 1]",
    "[caption 2]",
    "[caption 1]",
    "[caption 3]",
  ]);
  await expect(table.locator("a.autonumber")).toHaveText(["[1]", "[2]", "[3]"]);
  await expect(page.locator(".reference-text")).toHaveText([
    "Before source",
    "Caption source",
    "Second caption source",
  ]);
}

for (const bundler of ["vite", "webpack"]) {
  test.describe(`@consumer ${bundler}`, () => {
    test.afterEach(async ({ page }) => {
      expect(await page.evaluate(() => "Parser" in globalThis)).toBe(false);
    });

    test("parse-only page executes parse and prepare without the root entry", async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(`/${bundler}/parse.html`);
      const result = await readResult(page);
      expect(result).toMatchObject({
        parser: packageJson.name,
        parserVersion: packageJson.version,
        heading: "Head",
        linkText: "label",
        tableCells: ["a", "b"],
        ranges: { emptyParameter: [4, 4], includeContent: [19, 20] },
      });
      expect(result.sourceLength).toBeGreaterThan(0);
      expect(result.nodes).toBeGreaterThan(0);
      await expect(page.locator("#root")).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test("root component renders the article", async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(`/${bundler}/index.html`);
      await expectArticle(page);
      await expect(page.locator(".wikitext-link").first()).toHaveText("label");
      await expect(page.locator(".wikitable td")).toHaveText(["a", "b"]);
      expect(errors).toEqual([]);
    });

    test("worker handles concurrent previews, cancellation, and recovery", async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(`/${bundler}/worker.html`);
      const result = await readResult(page);
      expect(result).toMatchObject({
        type: "result",
        parser: packageJson.name,
        heading: "Worker",
        paragraph: expect.stringContaining("Hello Ada!"),
        linkText: "link",
        concurrentParagraph: "Hello Grace!",
        cancellation: "AbortError",
        failureCode: "SOURCE_TOO_LONG",
        recoveredParagraph: "Hello Retry!",
      });
      expect(result.recordCount).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    });

    test("view-only page renders a prepared snapshot without the parser", async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto(`/view-${bundler}/`);
      await expect(page.locator('a[href="/wiki/A"]').first()).toHaveText("label");
      await expectArticle(page);
      expect(errors).toEqual([]);
    });
  });
}
