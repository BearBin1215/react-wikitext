import { expect, test, type Page } from "@playwright/test";
import packageJson from "../../../package.json" with { type: "json" };

interface ConsumerResult {
  readonly type?: string;
  readonly message?: string;
  readonly parser?: string;
  readonly parserVersion?: string;
  readonly sourceLength?: number;
  readonly nodes?: number;
  readonly heading?: string | null;
  readonly paragraph?: string | null;
  readonly link?: { text: string; href: string | null; tag: string | null } | null;
  readonly tableCells?: readonly string[];
  readonly concurrentParagraph?: string;
  readonly cancellation?: string;
  readonly failureCode?: string;
  readonly recoveredParagraph?: string;
  readonly recordCount?: number;
  readonly ranges?: {
    readonly emptyParameter: readonly number[];
    readonly includeContent: readonly number[];
  };
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("requestfailed", (request) => {
    errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ""}`);
  });
  return errors;
}

async function readResult(page: Page): Promise<ConsumerResult> {
  await page.waitForFunction(
    () => Boolean((globalThis as { consumerResult?: unknown }).consumerResult),
    undefined,
    { timeout: 30_000 },
  );
  return page.evaluate(
    () => (globalThis as { consumerResult?: ConsumerResult }).consumerResult as ConsumerResult,
  );
}

function expectParseResult(result: ConsumerResult): void {
  expect(result.parser).toBe(packageJson.name);
  expect(result.parserVersion).toBe(packageJson.version);
  expect(result.sourceLength).toBeGreaterThan(0);
  expect(result.nodes).toBeGreaterThan(0);
  expect(result.heading).toBe("Head");
  expect(result.link?.text).toBe("label");
  expect(result.tableCells).toEqual(["a", "b"]);
  expect(result.ranges).toEqual({ emptyParameter: [4, 4], includeContent: [19, 20] });
}

function expectWorkerResult(result: ConsumerResult): void {
  expect(result.type).toBe("result");
  expect(result.parser).toBe(packageJson.name);
  expect(result.recordCount).toBeGreaterThan(0);
  expect(result.heading).toBe("Worker");
  expect(result.paragraph).toContain("Hello Ada!");
  expect(result.link?.text).toBe("link");
  expect(result.concurrentParagraph).toBe("Hello Grace!");
  expect(result.cancellation).toBe("AbortError");
  expect(result.failureCode).toBe("SOURCE_TOO_LONG");
  expect(result.recoveredParagraph).toBe("Hello Retry!");
}

async function expectRootDom(page: Page): Promise<void> {
  await expect(page.locator("h2")).toHaveText("Head");
  await expect(page.locator(".wikitext-link").first()).toHaveText("label");
  await expect(page.locator("table td").first()).toHaveText("a");
  await expect(page.locator("table td").nth(1)).toHaveText("b");
  await expectOptionalHtml(page);
  await expectTableCaptions(page);
  await expectReferenceSpacing(page);
}

async function expectOptionalHtml(page: Page): Promise<void> {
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

function hasGlobalParser(page: Page): Promise<boolean> {
  return page.evaluate(() => typeof (globalThis as { Parser?: unknown }).Parser !== "undefined");
}

test.describe("@consumer vite", () => {
  test("parse-only page executes parse and prepare without the root entry", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/vite/parse.html");
    expectParseResult(await readResult(page));
    expect(await hasGlobalParser(page)).toBe(false);
    await expect(page.locator("#root")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("root component page renders the same fixture", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/vite/index.html");
    await expectRootDom(page);
    expect(await hasGlobalParser(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("module worker handles concurrent previews, cancellation, and recovery", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/vite/worker.html");
    expectWorkerResult(await readResult(page));
    expect(await hasGlobalParser(page)).toBe(false);
    expect(errors).toEqual([]);
  });
});

test.describe("@consumer webpack", () => {
  test("parse-only page executes parse and prepare without the root entry", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/webpack/parse.html");
    expectParseResult(await readResult(page));
    expect(await hasGlobalParser(page)).toBe(false);
    await expect(page.locator("#root")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("root component page renders the same fixture", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/webpack/index.html");
    await expectRootDom(page);
    expect(await hasGlobalParser(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("worker handles concurrent previews, cancellation, and recovery", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/webpack/worker-page.html");
    expectWorkerResult(await readResult(page));
    expect(await hasGlobalParser(page)).toBe(false);
    expect(errors).toEqual([]);
  });
});

test.describe("@consumer view", () => {
  test("Vite view-only page renders a pre-prepared snapshot without the parser", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.goto("/view-vite/");
    await expect(page.locator("h2")).toHaveText("Head");
    await expect(page.locator('a[href="/wiki/A"]').first()).toHaveText("label");
    await expectOptionalHtml(page);
    await expectTableCaptions(page);
    await expectReferenceSpacing(page);
    expect(await hasGlobalParser(page)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("webpack view-only page renders the same snapshot without the parser", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/view-webpack/");
    await expect(page.locator("h2")).toHaveText("Head");
    await expect(page.locator('a[href="/wiki/A"]').first()).toHaveText("label");
    await expectOptionalHtml(page);
    await expectTableCaptions(page);
    await expectReferenceSpacing(page);
    expect(await hasGlobalParser(page)).toBe(false);
    expect(errors).toEqual([]);
  });
});
