import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const apiUrl = process.argv[2];
if (!apiUrl) {
  throw new Error("Usage: pnpm oracle:mediawiki <api.php URL>");
}

const { cases, generator, lang, headingDom } = JSON.parse(
  readFileSync(new URL("cases.json", import.meta.url), "utf8"),
);

async function request(params, context) {
  const response = await fetch(apiUrl, {
    method: "POST",
    body: new URLSearchParams({ ...params, format: "json", formatversion: "2" }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(context + ": HTTP " + response.status);
  }
  const payload = await response.json();
  if (payload.error) {
    throw new Error(context + ": " + payload.error.info);
  }
  return payload;
}

const { query } = await request(
  { action: "query", meta: "siteinfo", siprop: "general" },
  "siteinfo",
);
const site = query.general;
if (site.generator !== generator || site.lang !== lang) {
  throw new Error(
    "Expected " + generator + " (" + lang + "), got " + site.generator + " (" + site.lang + ")",
  );
}

const recorded = [];
for (const [id, source] of Object.entries(cases)) {
  // oxlint-disable-next-line no-await-in-loop -- 顺序请求，避免集中请求站点。
  const { parse } = await request(
    {
      action: "parse",
      text: source,
      contentmodel: "wikitext",
      prop: "text",
      disablelimitreport: "1",
      disableeditsection: "1",
      useskin: "vector-2022",
    },
    id,
  );
  const body = /^<div class="mw-content-ltr mw-parser-output"[^>]*>([\s\S]*)<\/div>\n?$/u.exec(
    parse.text,
  );
  if (!body) {
    throw new Error(id + ": unexpected MediaWiki output wrapper");
  }
  if (headingDom === "modern" && /class="mw-headline"/u.test(body[1])) {
    throw new Error(
      id +
        ": expected modern heading DOM; disable ParserEnableLegacyHeadingDOM on the recording site.",
    );
  }
  recorded.push([id + ".html", body[1].replace(/\n?$/u, "\n")]);
}

// 所有请求成功后才写入，避免请求失败时只更新一部分夹具。
const expectedDir = new URL("expected/", import.meta.url);
mkdirSync(expectedDir, { recursive: true });
for (const [file, html] of recorded) {
  writeFileSync(new URL(file, expectedDir), html);
}
console.log("Recorded " + recorded.length + " cases from " + generator + " (" + lang + ").");
