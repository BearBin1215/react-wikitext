import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const EVIDENCE_DIR = resolve("test-results/a11y");

/**
 * axe 无法自动判定、需要人工复核的项目。新增条目必须先给出理由，
 * 不允许用“忽略全部 incomplete”代替逐项归类。
 *
 * color-contrast 涉及三类目标：引用上标/回链只含 `[N]`/`↑`，浮动 table-caption
 * 与周围元素重叠，AST 折叠控件只含 `+`/`−`；axe 都无法可靠计算前景色。
 */
const CLASSIFIED_INCOMPLETE: Readonly<Record<string, string>> = {
  "color-contrast":
    "引用符号、浮动 table-caption 与 AST 折叠符号的绘制上下文使 axe 无法可靠判断对比度，需人工核对对应主题中的前景色和背景色。",
  "label-content-name-mismatch":
    "单条引用回链可见上箭头，名称包含该箭头与引用序号；axe 无法判定辅助技术怎样朗读符号及是否便于语音控制，需人工听读确认。",
};

interface Focused {
  readonly tag: string;
  readonly className: string;
  readonly text: string;
  readonly href: string | null;
  readonly outlineStyle: string;
  readonly role: string;
  readonly treeLabel: string;
  readonly rowOutlineStyle: string;
  readonly tocLink: boolean;
  readonly referenceLink: boolean;
  readonly tocToggle: boolean;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    // 错误边界场景会主动抛出 fixture failure；React 会把它打到 console，属于预期输入。
    if (message.type() === "error" && !message.text().includes("fixture failure")) {
      errors.push(`console: ${message.text()}`);
    }
  });
  page.on("requestfailed", (request) => {
    errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ""}`);
  });
  return errors;
}

async function scan(page: Page, name: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(
    resolve(EVIDENCE_DIR, `${name}.json`),
    `${JSON.stringify(
      {
        url: page.url(),
        tags: TAGS,
        violations: results.violations,
        incomplete: results.incomplete.map((item) => ({
          id: item.id,
          impact: item.impact,
          targets: item.nodes.map((node) => node.target),
          classification: CLASSIFIED_INCOMPLETE[item.id] ?? null,
        })),
      },
      null,
      2,
    )}\n`,
  );
  expect(
    results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([]);
  expect(
    results.incomplete
      .filter((item) => CLASSIFIED_INCOMPLETE[item.id] === undefined)
      .map((item) => item.id),
  ).toEqual([]);
  // 例外只覆盖引用上标、浮动缩略图说明与 AST 折叠控件，不能扩散到其他元素。
  const classifiedTargets = results.incomplete
    .filter((item) => CLASSIFIED_INCOMPLETE[item.id] !== undefined)
    .flatMap((item) => item.nodes.map((node) => node.target.join(" ")));
  expect(
    classifiedTargets.every(
      (target) =>
        target.includes("cite_ref") ||
        target.includes("mw-cite-backlink") ||
        target.includes("figcaption") ||
        target.includes("wikitext-tree__toggle"),
    ),
  ).toBe(true);
}

async function expectTreeTargetSizes(page: Page): Promise<void> {
  const rows = await page.locator(".wikitext-tree__row").evaluateAll((elements) =>
    elements.map((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    }),
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every(({ width, height }) => width >= 24 && height >= 24)).toBe(true);

  const toggles = await page.locator(".wikitext-tree__toggle").evaluateAll((elements) =>
    elements.map((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    }),
  );
  expect(toggles.length).toBeGreaterThan(0);
  expect(toggles.every(({ width, height }) => width >= 24 && height >= 24)).toBe(true);

  const indentation = await page.locator(".wikitext-tree__children").evaluateAll((groups) =>
    groups.flatMap((group) => {
      const parentRow = group.parentElement?.querySelector<HTMLElement>(
        ":scope > .wikitext-tree__row",
      );
      const childRow = group.querySelector<HTMLElement>(
        ":scope > [role='treeitem'] > .wikitext-tree__row",
      );
      return parentRow && childRow
        ? [childRow.getBoundingClientRect().left - parentRow.getBoundingClientRect().left]
        : [];
    }),
  );
  expect(indentation.length).toBeGreaterThan(0);
  expect(indentation.every((offset) => offset >= 24)).toBe(true);
}

async function focused(page: Page): Promise<Focused> {
  return page.evaluate(() => {
    const element = globalThis.document.activeElement as HTMLElement | null;
    const row = element?.querySelector<HTMLElement>(":scope > .wikitext-tree__row");
    return {
      tag: element?.tagName.toLowerCase() ?? "",
      className: typeof element?.className === "string" ? element.className : "",
      text: element?.textContent?.trim().slice(0, 80) ?? "",
      href: element instanceof HTMLAnchorElement ? element.getAttribute("href") : null,
      outlineStyle: element ? getComputedStyle(element).outlineStyle : "",
      role:
        element?.getAttribute("role") ??
        (element instanceof HTMLInputElement && element.type === "checkbox" ? "checkbox" : ""),
      treeLabel: element?.getAttribute("data-tree-label") ?? "",
      rowOutlineStyle: row ? getComputedStyle(row).outlineStyle : "",
      tocLink: element?.matches(".toc li > a") ?? false,
      referenceLink: element?.matches("sup.reference > a") ?? false,
      tocToggle: element?.matches(".toc .toctogglecheckbox") ?? false,
    };
  });
}

async function tabUntil(page: Page, predicate: (value: Focused) => boolean): Promise<Focused> {
  const seen: string[] = [];
  let previous = "";
  for (let index = 0; index < 250; index++) {
    // oxlint-disable-next-line no-await-in-loop -- 键盘焦点必须按顺序推进
    await page.keyboard.press("Tab");
    // oxlint-disable-next-line no-await-in-loop -- 每次读取当前焦点元素
    const value = await focused(page);
    const key = `${value.tag}.${value.treeLabel || value.className}.${value.text}.${value.href ?? ""}`;
    if (key === previous && value.tag !== "body") {
      throw new Error(`Focus appears trapped on ${key}`);
    }
    previous = key;
    seen.push(key);
    if (predicate(value)) {
      return value;
    }
  }
  throw new Error(`Focus target not reachable. Visited: ${seen.slice(-10).join(" | ")}`);
}

test.describe("@a11y", () => {
  test("light theme fixture passes WCAG 2.1 A/AA and 2.2 AA axe rules", async ({
    page,
  }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto("/a11y/");
    await expect(page.locator(".wikitext-view").first()).toBeVisible();
    await expect(page.locator(".toc").first()).toBeVisible();
    await expect(page.locator("[role='doc-endnotes']").first()).toBeVisible();
    await scan(page, "light");
    await expectTreeTargetSizes(page);
    const row = page.locator(".wikitext-tree__row:not(.is-selected)").first();
    await row.hover();
    await expect(row.locator(".wikitext-tree__type").first()).toHaveCSS("color", "rgb(31, 35, 40)");
    await testInfo.attach("a11y-light", {
      path: resolve(EVIDENCE_DIR, "light.json"),
      contentType: "application/json",
    });
    expect(errors).toEqual([]);
  });

  test("explicit dark theme passes WCAG 2.1 A/AA and 2.2 AA axe rules", async ({
    page,
  }, testInfo) => {
    const errors = collectErrors(page);
    await page.goto("/a11y/dark.html");
    const main = page.locator("main[data-wikitext-theme='dark']");
    await expect(main).toBeVisible();
    await expect
      .poll(() => main.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe("rgb(13, 17, 23)");
    await scan(page, "dark");
    await expectTreeTargetSizes(page);
    const row = page.locator(".wikitext-tree__row:not(.is-selected)").first();
    await row.hover();
    await expect(row.locator(".wikitext-tree__type").first()).toHaveCSS(
      "color",
      "rgb(230, 237, 243)",
    );
    await testInfo.attach("a11y-dark", {
      path: resolve(EVIDENCE_DIR, "dark.json"),
      contentType: "application/json",
    });
    expect(errors).toEqual([]);
  });

  test("the full theme follows Minerva's scripted TOC toggle without affecting other skins", async ({
    page,
  }) => {
    await page.goto("/a11y/");
    const toc = page.locator("#second-toc");
    const link = toc.getByRole("link", { name: /Alpha/u, includeHidden: true });
    const label = toc.locator("label");
    const toggle = toc.locator(".toctogglecheckbox");
    const showName = "Toggle table of contents show";
    const hideName = "Toggle table of contents hide";
    const caption = () => label.evaluate((el) => getComputedStyle(el, "::after").content);
    await expect(link).toBeVisible();
    await expect(toc.getByRole("checkbox", { name: hideName })).toHaveAttribute(
      "aria-controls",
      "second-mw-toc-list",
    );
    await expect(toggle).not.toBeChecked();
    await label.click();
    await expect(link).toBeHidden();
    await expect(toc.getByRole("checkbox", { name: showName })).toBeChecked();
    await toggle.press("Space");
    await expect(link).toBeVisible();
    await expect(toc.getByRole("checkbox", { name: hideName })).not.toBeChecked();

    await page.evaluate(() => {
      document.documentElement.classList.add("client-js");
      document.body.classList.add("skin-minerva");
    });
    await page.addStyleTag({
      content: `
      .client-js .toc .toctogglecheckbox ~ ul { visibility: hidden; height: 0; }
      .client-js .toc .toctogglecheckbox:checked ~ ul { visibility: visible; height: auto; }
    `,
    });
    await expect(link).toBeHidden();
    await label.click();
    await expect(link).toBeVisible();
    await expect(toc.getByRole("checkbox", { name: hideName })).toBeChecked();
    await expect.poll(caption).toBe('"hide"');
    await toggle.press("Space");
    await expect(link).toBeHidden();
    await expect(toc.getByRole("checkbox", { name: showName })).not.toBeChecked();
    await expect.poll(caption).toBe('"show"');
    await page.keyboard.press("Space");
    await expect(toc.getByRole("checkbox", { name: hideName })).toBeChecked();
    await link.click();
    await expect(page.locator(":target")).toHaveId("second-Alpha");
  });

  test("keyboard reaches TOC, reference and backlink with visible focus", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/a11y/");
    await expect(page.locator(".toc").first()).toBeVisible();
    const placeholder = page
      .locator(".wikitext-file")
      .filter({ has: page.locator(".wikitext-file__label") })
      .first();
    await expect(placeholder).toBeVisible();
    await expect(placeholder.locator("a, button, [role='button'], [tabindex]")).toHaveCount(0);

    const toggle = await tabUntil(page, (value) => value.tocToggle);
    expect(toggle.role).toBe("checkbox");
    expect(toggle.outlineStyle).not.toBe("none");
    const firstToggle = page.locator(".toc .toctogglecheckbox").first();
    await expect(firstToggle).toBeFocused();
    await expect(firstToggle).not.toBeChecked();
    await page.keyboard.press("Space");
    await expect(firstToggle).toBeChecked();
    await page.keyboard.press("Space");
    await expect(firstToggle).not.toBeChecked();

    const toc = await tabUntil(page, (value) => value.tocLink);
    expect(toc.outlineStyle).not.toBe("none");
    expect(toc.href).toMatch(/^#/u);
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => globalThis.location.hash)).toBe(toc.href);

    const reference = await tabUntil(page, (value) => value.referenceLink);
    expect(reference.outlineStyle).not.toBe("none");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => globalThis.location.hash)).toMatch(/cite_note-/u);

    const backlink = await tabUntil(page, (value) => value.role === "doc-backlink");
    expect(backlink.outlineStyle).not.toBe("none");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => globalThis.location.hash)).toMatch(/cite_ref-/u);

    expect(errors).toEqual([]);
  });

  test("render errors appear in a live alert after client interaction", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/a11y/");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "Trigger render error" }).click();
    const alert = page.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Render failed: table");
    await expect(alert.locator("pre")).toHaveText("{|\n| a\n|}");
    expect(errors).toEqual([]);
  });

  test("reference batches keep distinct targets and note directions", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/a11y/");
    const view = page.locator(".wikitext-view").first();
    await expect(view.locator("[role='doc-endnotes']")).toHaveCount(3);
    const plainList = view.locator('ol[role="doc-endnotes"]');
    await expect(plainList).toBeVisible();
    await expect(plainList.locator(".reference-text")).toHaveCSS("direction", "rtl");
    await expect(view.locator(".mw-ext-cite-error")).toHaveCount(2);
    const links = view.locator("sup.reference a");
    await links.nth(2).click();
    const target = await links.nth(2).getAttribute("href");
    expect(target).toBeTruthy();
    expect(await links.first().getAttribute("href")).not.toBe(target);
    await expect.poll(() => page.evaluate(() => globalThis.location.hash)).toBe(target);
    const note = page.locator(target!);
    await expect(note.locator(".reference-text")).toHaveText("Second batch note");
    const backlink = note.locator(".mw-cite-backlink a").last();
    const backTarget = await backlink.getAttribute("href");
    await backlink.click();
    await expect.poll(() => page.evaluate(() => globalThis.location.hash)).toBe(backTarget);
    expect(errors).toEqual([]);
  });

  test("devtools tree supports keyboard navigation, selection and search", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/a11y/");
    await expect(page.locator(".wikitext-tree").first()).toBeVisible();
    await expect(page.locator(".wikitext-inspector").first()).toBeVisible();

    const search = page.getByLabel("Search nodes");
    await search.focus();
    const item = await tabUntil(page, (value) => value.role === "treeitem");
    expect(item.rowOutlineStyle).not.toBe("none");

    await page.keyboard.press("ArrowDown");
    const next = await focused(page);
    expect(next.role).toBe("treeitem");
    expect(next.treeLabel).not.toBe(item.treeLabel);
    expect(next.rowOutlineStyle).not.toBe("none");

    await page.keyboard.press("Enter");
    await expect(page.locator(".wikitext-inspector__type")).toHaveText("text");

    await search.fill("text");
    await page.keyboard.press("ArrowDown");
    expect((await focused(page)).className).toContain("wikitext-tree__result");
    await page.keyboard.press("Escape");
    await expect(search).toHaveValue("");
    expect((await focused(page)).tag).toBe("input");

    expect(errors).toEqual([]);
  });
});
