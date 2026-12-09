import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { prepareWikitext } from "@/hast";
import { createWikiparser } from "@/parse";
import { WikitextView } from "@/view";
import { CORPUS_CONFIGS, type CorpusPage } from "./configs";
import { structure } from "../helpers/mediawikiDom";
import { MEDIAWIKI_COMPARE_OPTIONS } from "../helpers/parse";

const dir = process.env.CORPUS_DIR ?? ".tmp-corpus";
const api = process.env.CORPUS_MEDIAWIKI_API;
const configName = process.env.CORPUS_LIVE_CONFIG ?? "default";
const limit = Number(process.env.CORPUS_LIVE_LIMIT ?? "40");

/** 目录、分类底栏与编辑链接由宿主与站点决定，不参与结构比较。 */
const NOISE = ".toc, #toc, .wikitext-toc, .catlinks, .wikitext-categories, .mw-editsection";

type LiveStatus = "identical" | "different" | "skipped" | "error";

interface LiveRow {
  readonly title: string;
  readonly chars: number;
  readonly status: LiveStatus;
  readonly note: string;
  readonly differences: readonly string[];
}

function normalize(html: string, library: boolean): string[] {
  const dom = new JSDOM("<template></template>");
  const template = dom.window.document.querySelector("template")!;
  template.innerHTML = html;
  const root = library
    ? (template.content.firstElementChild ?? template.content)
    : template.content;
  for (const node of root.querySelectorAll(NOISE)) {
    node.remove();
  }
  return structure(root);
}

function diffLines(actual: readonly string[], expected: readonly string[]): string[] {
  const differences: string[] = [];
  for (let index = 0; index < Math.max(actual.length, expected.length); index++) {
    if (actual[index] !== expected[index]) {
      differences.push(
        `#${index} library: ${actual[index] ?? "<missing>"} | MediaWiki: ${expected[index] ?? "<missing>"}`,
      );
    }
    if (differences.length >= 50) {
      break;
    }
  }
  return differences;
}

async function request(params: Record<string, string>): Promise<Record<string, any>> {
  const response = await fetch(api!, {
    method: "POST",
    body: new URLSearchParams({ ...params, format: "json", formatversion: "2" }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload = (await response.json()) as Record<string, any>;
  if (payload.error) {
    throw new Error(String(payload.error.info));
  }
  return payload;
}

it.skipIf(!api)("compares corpus pages with a live MediaWiki instance", async () => {
  const pagesPath = join(dir, "pages.json");
  if (!existsSync(pagesPath)) {
    throw new Error(
      `Missing ${pagesPath}; run pnpm corpus:extract --dump <mediawiki-export.xml> first.`,
    );
  }
  const config = CORPUS_CONFIGS[configName];
  if (!config) {
    throw new Error(
      `Unknown CORPUS_LIVE_CONFIG entry "${configName}"; available: ${Object.keys(CORPUS_CONFIGS).join(", ")}.`,
    );
  }
  const pages = JSON.parse(readFileSync(pagesPath, "utf8")) as CorpusPage[];
  const selected = limit > 0 ? pages.slice(0, limit) : pages;
  const parser = createWikiparser({ config });

  const { query } = await request({ action: "query", meta: "siteinfo", siprop: "general" });
  const site = `${query.general.generator} (${query.general.lang})`;

  const rows: LiveRow[] = [];
  for (const page of selected) {
    let html: string;
    try {
      html = renderToStaticMarkup(
        createElement(WikitextView, {
          snapshot: prepareWikitext(
            parser.parse(page.text, { pageName: page.title, retainSyntax: true }),
            MEDIAWIKI_COMPARE_OPTIONS,
          ),
        }),
      );
    } catch (error) {
      rows.push({
        title: page.title,
        chars: page.chars,
        status: "skipped",
        note: error instanceof Error ? error.message : String(error),
        differences: [],
      });
      continue;
    }

    try {
      // oxlint-disable-next-line no-await-in-loop -- 顺序请求，避免对站点造成并发压力。
      const { parse } = await request({
        action: "parse",
        text: page.text,
        title: page.title,
        contentmodel: "wikitext",
        prop: "text",
        disablelimitreport: "1",
        disableeditsection: "1",
      });
      const body = /^<div class="mw-content-ltr mw-parser-output"[^>]*>([\s\S]*)<\/div>\n?$/u.exec(
        String(parse.text),
      );
      if (!body) {
        throw new Error("unexpected MediaWiki output wrapper");
      }
      const differences = diffLines(normalize(html, true), normalize(body[1]!, false));
      rows.push({
        title: page.title,
        chars: page.chars,
        status: differences.length === 0 ? "identical" : "different",
        note: "",
        differences,
      });
    } catch (error) {
      rows.push({
        title: page.title,
        chars: page.chars,
        status: "error",
        note: error instanceof Error ? error.message : String(error),
        differences: [],
      });
    }
  }

  writeFileSync(
    join(dir, "live-report.json"),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), site, config: configName, rows },
      null,
      2,
    ),
  );
  const count = (status: LiveStatus): number => rows.filter((row) => row.status === status).length;
  const lines = [
    "# MediaWiki live comparison",
    "",
    `- Generated: ${new Date().toISOString()}`,
    `- Site: ${site}`,
    `- Config: ${configName}`,
    `- Pages: ${rows.length}; identical: ${count("identical")}; different: ${count("different")}; ` +
      `skipped: ${count("skipped")}; error: ${count("error")}`,
    "",
    "| Title | Chars | Status | Diff lines | Note |",
    "| --- | ---: | --- | ---: | --- |",
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.title} | ${row.chars} | ${row.status} | ${row.differences.length} | ${row.note} |`,
    );
  }
  writeFileSync(join(dir, "live-summary.md"), lines.join("\n") + "\n");
  console.log(`MediaWiki live comparison written to ${join(dir, "live-summary.md")}`);
  // 对照本身只报告差异；这里只确认每个页面都产出了一行结果。
  expect(rows).toHaveLength(selected.length);
});
