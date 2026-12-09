import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeXML } from "entities";

// over-100k 桶在默认预算下整页拒绝，用来确认拒绝行为而不是校验渲染。
const BUCKETS = [
  { name: "under-1k", min: 0, max: 1000, limit: 250 },
  { name: "1k-10k", min: 1000, max: 10_000, limit: 350 },
  { name: "10k-50k", min: 10_000, max: 50_000, limit: 200 },
  { name: "50k-100k", min: 50_000, max: 100_000, limit: 75 },
  { name: "over-100k", min: 100_000, max: 1_000_000, limit: 25 },
];

const FEATURES = {
  emptyParameter: (text) => text.includes("|}}"),
  emptyNamed: (text) => text.includes("=}}"),
  emptyLink: (text) => text.includes("|]]"),
  include: (text) => text.includes("<includeonly"),
  fileExternal: (text) => text.includes("|link=http"),
  converter: (text) => text.includes("-{"),
  references: (text) => text.includes("<ref"),
  tables: (text) => text.includes("{|"),
  crlf: (text) => text.includes("\r\n"),
};
const FEATURE_LIMIT = 20;
const FEATURE_MAX_CHARS = 100_000;

/** 保留哈希最小的 limit 个候选，内存占用与 dump 规模无关，且同一 dump 的抽样结果稳定。 */
class BoundedSelection {
  constructor(limit) {
    this.limit = limit;
    this.items = [];
  }

  add(item) {
    this.items.push(item);
    if (this.items.length > this.limit * 2) {
      this.trim();
    }
  }

  trim() {
    this.items.sort((left, right) =>
      left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0,
    );
    this.items.length = Math.min(this.items.length, this.limit);
  }

  values() {
    this.trim();
    return this.items;
  }
}

function escapeXml(text) {
  return text
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

async function readHead(path, bytes) {
  const stream = createReadStream(path, { encoding: "utf8" });
  let head = "";
  for await (const chunk of stream) {
    head += chunk;
    if (head.length >= bytes) {
      break;
    }
  }
  stream.destroy();
  return head;
}

const dump = process.argv[process.argv.indexOf("--dump") + 1];
if (!dump || process.argv.indexOf("--dump") === -1) {
  throw new Error(
    "Usage: node tests/corpus/extract.mjs --dump <mediawiki-export.xml>\n" +
      "Set CORPUS_DIR to change the output directory (default .tmp-corpus).",
  );
}
const outDir = process.env.CORPUS_DIR ?? ".tmp-corpus";
mkdirSync(outDir, { recursive: true });

const head = await readHead(dump, 65_536);
const lang = /xml:lang="([^"]+)"/u.exec(head)?.[1] ?? "en";
const siteName = decodeXML(/<sitename>([\s\S]*?)<\/sitename>/u.exec(head)?.[1] ?? "Corpus");
const generator = decodeXML(/<generator>([\s\S]*?)<\/generator>/u.exec(head)?.[1] ?? "MediaWiki");

const bucketSelections = new Map(
  BUCKETS.map((bucket) => [bucket.name, new BoundedSelection(bucket.limit)]),
);
const featureSelections = new Map(
  Object.keys(FEATURES).map((name) => [name, new BoundedSelection(FEATURE_LIMIT)]),
);
const templatesXml = createWriteStream(join(outDir, "templates.xml"));
templatesXml.write(
  `<mediawiki xmlns="http://www.mediawiki.org/xml/export-0.11/" version="0.11" xml:lang="${escapeXml(lang)}">\n` +
    `<siteinfo><sitename>${escapeXml(siteName)}</sitename><dbname>corpus_validation</dbname>` +
    `<base>http://localhost/</base><generator>${escapeXml(generator)}</generator><case>first-letter</case>` +
    `<namespaces><namespace key="0" case="first-letter"/><namespace key="10" case="first-letter">Template</namespace></namespaces>` +
    `</siteinfo>\n`,
);
const importedAt = new Date().toISOString();
let templateCount = 0;

function handleBlock(block) {
  const title = /<title>([\s\S]*?)<\/title>/u.exec(block)?.[1];
  if (title === undefined) {
    return;
  }
  const decodedTitle = decodeXML(title);
  const ns = Number(/<ns>(-?\d+)<\/ns>/u.exec(block)?.[1] ?? Number.NaN);
  // 空页面导出为自闭合 `<text />`，正则需要同时覆盖两种形态。
  const text = decodeXML(/<text\b[^>]*?(?:\/>|>([\s\S]*?)<\/text>)/u.exec(block)?.[1] ?? "");

  if (ns === 10) {
    templateCount += 1;
    templatesXml.write(
      `<page><title>${escapeXml(decodedTitle)}</title><ns>10</ns><id>${templateCount}</id>` +
        `<revision><id>${templateCount}</id><timestamp>${importedAt}</timestamp>` +
        `<contributor><username>Corpus validation</username></contributor>` +
        `<comment>Corpus validation import</comment><model>wikitext</model><format>text/x-wiki</format>` +
        `<text xml:space="preserve">${escapeXml(text)}</text></revision></page>\n`,
    );
    return;
  }
  if (ns !== 0) {
    return;
  }

  const chars = text.length;
  const hash = createHash("sha256").update(decodedTitle).digest("hex");
  const page = { title: decodedTitle, chars, hash, text, bucket: undefined, reasons: [] };
  const bucket = BUCKETS.find((candidate) => chars >= candidate.min && chars < candidate.max);
  if (bucket) {
    page.bucket = bucket.name;
    page.reasons.push("size-sample");
    bucketSelections.get(bucket.name).add(page);
  }
  if (chars < FEATURE_MAX_CHARS) {
    for (const [name, matches] of Object.entries(FEATURES)) {
      if (matches(text)) {
        featureSelections.get(name).add({ ...page, reasons: [...page.reasons, name] });
      }
    }
  }
}

let buffer = "";
for await (const chunk of createReadStream(dump, { encoding: "utf8" })) {
  buffer += chunk;
  for (let end = buffer.indexOf("</page>"); end !== -1; end = buffer.indexOf("</page>")) {
    const block = buffer.slice(0, end);
    buffer = buffer.slice(end + "</page>".length);
    handleBlock(block);
  }
}

templatesXml.write("</mediawiki>\n");
await new Promise((resolve) => templatesXml.end(resolve));

const selected = new Map();
for (const selection of [...bucketSelections.values(), ...featureSelections.values()]) {
  for (const page of selection.values()) {
    const existing = selected.get(page.title);
    if (existing) {
      existing.reasons = [...new Set([...existing.reasons, ...page.reasons])];
    } else {
      selected.set(page.title, { ...page, bucket: page.bucket ?? "feature" });
    }
  }
}
const pages = [...selected.values()]
  .map(({ title, chars, bucket, reasons, text }) => ({ title, chars, bucket, reasons, text }))
  .toSorted((left, right) => (left.title < right.title ? -1 : left.title > right.title ? 1 : 0));

writeFileSync(join(outDir, "pages.json"), JSON.stringify(pages));

const buckets = BUCKETS.map(
  (bucket) => `${bucket.name}=${pages.filter((page) => page.bucket === bucket.name).length}`,
);
console.log(
  `Extracted ${pages.length} pages (${pages.reduce((total, page) => total + page.chars, 0)} chars, ` +
    `${buckets.join(" ")}) and ${templateCount} templates into ${outDir}.`,
);
