import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ParserConfig } from "@/configs";
import { prepareWikitext } from "@/hast";
import { createWikiparser, type WikitextParsedSnapshot, type WikitextParser } from "@/parse";
import { WikitextView } from "@/view";
import { CORPUS_CONFIGS, type CorpusPage } from "./configs";
import {
  compareSyntaxRanges,
  MEDIAWIKI_COMPARE_OPTIONS,
  type RangeDifference,
} from "../helpers/parse";

type Status = "ok" | "parse-error" | "oracle-error" | "render-error";

interface PageResult {
  readonly key: string;
  readonly config: string;
  readonly title: string;
  readonly chars: number;
  readonly status: Status;
  readonly code: string;
  readonly message: string;
  readonly htmlHash: string;
  readonly rangeDiffs: number;
  readonly rangeExamples: readonly RangeDifference[];
}

const dir = process.env.CORPUS_DIR ?? ".tmp-corpus";
const configNames = (process.env.CORPUS_CONFIGS ?? "default,minimum,zhwiki")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const limit = Number(process.env.CORPUS_LIMIT ?? "0");
const baselinePath = process.env.CORPUS_BASELINE;

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

function describeError(error: unknown): { code: string; message: string } {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return { code: typeof code === "string" ? code : error.name, message: error.message };
  }
  return { code: "UNKNOWN", message: String(error) };
}

/** 按桶轮转取前 limit 页，避免按标题截断后只剩某一类体量。 */
function limitPages(pages: readonly CorpusPage[], max: number): CorpusPage[] {
  if (max <= 0 || pages.length <= max) {
    return [...pages];
  }
  const groups = new Map<string, CorpusPage[]>();
  for (const page of pages) {
    const group = groups.get(page.bucket);
    if (group) {
      group.push(page);
    } else {
      groups.set(page.bucket, [page]);
    }
  }
  const limited: CorpusPage[] = [];
  for (let index = 0; limited.length < max; index++) {
    let added = false;
    for (const group of groups.values()) {
      const page = group[index];
      if (!page) {
        continue;
      }
      limited.push(page);
      added = true;
      if (limited.length === max) {
        break;
      }
    }
    if (!added) {
      break;
    }
  }
  return limited;
}

function verifyPage(
  parser: WikitextParser,
  configName: string,
  config: ParserConfig,
  page: CorpusPage,
): { result: PageResult; html: string } {
  const base = {
    key: `${configName}\u0000${page.title}`,
    config: configName,
    title: page.title,
    chars: page.chars,
  };
  const failure = (status: Status, error: unknown, rangeDiffs: readonly RangeDifference[]) => {
    const { code, message } = describeError(error);
    return {
      result: {
        ...base,
        status,
        code,
        message,
        htmlHash: "",
        rangeDiffs: rangeDiffs.length,
        rangeExamples: rangeDiffs.slice(0, 5),
      },
      html: "",
    };
  };

  let snapshot: WikitextParsedSnapshot;
  try {
    snapshot = parser.parse(page.text, { pageName: page.title, retainSyntax: true });
  } catch (error) {
    return failure("parse-error", error, []);
  }

  let rangeDiffs: RangeDifference[];
  try {
    rangeDiffs = compareSyntaxRanges(snapshot, config, page.title);
  } catch (error) {
    return failure("oracle-error", error, []);
  }

  try {
    const html = renderToStaticMarkup(
      createElement(WikitextView, {
        snapshot: prepareWikitext(snapshot, MEDIAWIKI_COMPARE_OPTIONS),
      }),
    );
    return {
      result: {
        ...base,
        status: "ok",
        code: "",
        message: "",
        htmlHash: sha256(html),
        rangeDiffs: rangeDiffs.length,
        rangeExamples: rangeDiffs.slice(0, 5),
      },
      html,
    };
  } catch (error) {
    return failure("render-error", error, rangeDiffs);
  }
}

function summarize(
  results: readonly PageResult[],
  packageVersion: string,
  regressions: readonly string[],
  changes: readonly string[],
): string {
  const count = (rows: readonly PageResult[], status: Status): number =>
    rows.filter((row) => row.status === status).length;
  const lines = [
    "# Corpus regression report",
    "",
    `- Generated: ${new Date().toISOString()}`,
    `- Package version: ${packageVersion}`,
    `- Configs: ${configNames.join(", ")}`,
    `- Pages: ${new Set(results.map((row) => row.title)).size}`,
    "",
    "| Config | Pages | ok | parse-error | oracle-error | render-error | Pages with range diffs | Range diffs |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const name of configNames) {
    const rows = results.filter((row) => row.config === name);
    const withDiffs = rows.filter((row) => row.rangeDiffs > 0);
    lines.push(
      `| ${name} | ${rows.length} | ${count(rows, "ok")} | ${count(rows, "parse-error")} | ` +
        `${count(rows, "oracle-error")} | ${count(rows, "render-error")} | ${withDiffs.length} | ` +
        `${withDiffs.reduce((total, row) => total + row.rangeDiffs, 0)} |`,
    );
  }

  const codes = new Map<string, number>();
  for (const row of results.filter((entry) => entry.status !== "ok")) {
    const key = `${row.status}:${row.code}`;
    codes.set(key, (codes.get(key) ?? 0) + 1);
  }
  if (codes.size > 0) {
    lines.push("", "## Failure codes", "", "| Status:code | Count |", "| --- | ---: |");
    // oxlint-disable-next-line unicorn/no-array-sort -- 测试与项目共用 ES2022 类型配置。
    for (const [key, total] of [...codes].sort((left, right) => right[1] - left[1])) {
      lines.push(`| ${key} | ${total} |`);
    }
  }

  if (baselinePath) {
    lines.push("", `## Baseline comparison (${baselinePath})`, "");
    lines.push(`- Regressions: ${regressions.length}`);
    lines.push(`- Rendered output changes: ${changes.length}`);
    for (const entry of [...regressions, ...changes]) {
      lines.push(`  - ${entry}`);
    }
  }
  return lines.join("\n") + "\n";
}

it("verifies the extracted corpus against the Node parser oracle", () => {
  const pagesPath = join(dir, "pages.json");
  if (!existsSync(pagesPath)) {
    throw new Error(
      `Missing ${pagesPath}; run pnpm corpus:extract --dump <mediawiki-export.xml> first.`,
    );
  }
  const selected = limitPages(JSON.parse(readFileSync(pagesPath, "utf8")) as CorpusPage[], limit);
  const baseline = baselinePath
    ? new Map(
        (JSON.parse(readFileSync(baselinePath, "utf8")) as { pages: PageResult[] }).pages.map(
          (page) => [page.key, page],
        ),
      )
    : undefined;
  const changedDir = join(dir, "changed");
  const packageVersion = (
    JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version: string;
    }
  ).version;

  const results: PageResult[] = [];
  const regressions: string[] = [];
  const changes: string[] = [];
  for (const name of configNames) {
    const config = CORPUS_CONFIGS[name];
    if (!config) {
      throw new Error(
        `Unknown CORPUS_CONFIGS entry "${name}"; available: ${Object.keys(CORPUS_CONFIGS).join(", ")}.`,
      );
    }
    const parser = createWikiparser({ config });
    for (const page of selected) {
      const { result, html } = verifyPage(parser, name, config, page);
      results.push(result);
      const previous = baseline?.get(result.key);
      if (!previous) {
        continue;
      }
      const label = `${result.config} ${result.title}`;
      if (previous.status !== result.status || previous.code !== result.code) {
        regressions.push(
          `${label}: ${previous.status}${previous.code ? `:${previous.code}` : ""} -> ` +
            `${result.status}${result.code ? `:${result.code}` : ""}`,
        );
      } else if (previous.htmlHash !== result.htmlHash && result.status === "ok") {
        mkdirSync(changedDir, { recursive: true });
        const artifact = `${result.config}-${sha256(result.title).slice(0, 12)}`;
        writeFileSync(join(changedDir, `${artifact}.html`), html);
        writeFileSync(join(changedDir, `${artifact}.wiki`), page.text);
        changes.push(`${label} -> ${join("changed", artifact)}`);
      }
    }
  }

  writeFileSync(
    join(dir, "report.json"),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        packageVersion,
        configs: configNames,
        pages: results,
      },
      null,
      2,
    ),
  );
  writeFileSync(join(dir, "summary.md"), summarize(results, packageVersion, regressions, changes));
  console.log(`Corpus report written to ${join(dir, "summary.md")}`);

  const label = (row: PageResult): string =>
    `${row.config} ${row.title} (${row.status}${row.code ? `:${row.code}` : ""}, range diffs ${row.rangeDiffs})`;
  expect(selected.length).toBeGreaterThan(0);
  expect(results.filter((row) => row.status === "oracle-error").map(label)).toEqual([]);
  expect(results.filter((row) => row.status === "render-error").map(label)).toEqual([]);
  expect(results.filter((row) => row.rangeDiffs > 0).map(label)).toEqual([]);
  expect(regressions).toEqual([]);
});
