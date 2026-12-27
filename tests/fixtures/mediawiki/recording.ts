interface Suite {
  generator: string;
  lang: string;
  pageName: string;
  engine: string;
  skin: string;
  headingDom: string;
  general: Record<string, string | boolean>;
  extensions: Record<string, string | null>;
  cases: Record<string, string>;
  checks: Record<string, string[]>;
}

export interface Evidence {
  expanded?: string;
  links?: string[];
  images?: string[];
  categories?: { category: string; sortkey: string }[];
}

function isStringList(value: unknown) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

const validators: Record<keyof Evidence, (value: unknown) => boolean> = {
  expanded: (value) => typeof value === "string",
  links: isStringList,
  images: isStringList,
  categories: (value) =>
    Array.isArray(value) &&
    value.every((row) => typeof row?.category === "string" && typeof row.sortkey === "string"),
};

function checkField(id: string, key: string, value: unknown) {
  if (!Object.hasOwn(validators, key) || !validators[key as keyof Evidence](value)) {
    throw new Error("Missing or invalid " + id + "." + key);
  }
}

/** 录制与离线回放接受空数组和空字符串，但拒绝缺项、额外字段和 null。 */
export function checkEvidence(id: string, checks: readonly string[], value: unknown): Evidence {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== checks.length
  ) {
    throw new Error(id + ": unexpected evidence fields");
  }
  const evidence = value as Record<string, unknown>;
  for (const key of checks) checkField(id, key, evidence[key]);
  return evidence;
}

interface SiteInfo {
  general: Record<string, unknown>;
  extensions: { name: string; version?: string }[];
  skins: { code: string; unusable?: boolean }[];
}

export function checkSuites(suite: Suite, historical: Record<string, string>) {
  if (suite.engine !== "php" || suite.headingDom !== "modern" || !suite.pageName?.trim()) {
    throw new Error("Expected a page name and the PHP parser with modern heading DOM");
  }
  for (const id of Object.keys(suite.cases)) {
    if (!/^[a-z0-9-]+$/u.test(id) || Object.hasOwn(historical, id)) {
      throw new Error("Invalid or conflicting case ID: " + id);
    }
  }
  for (const [id, checks] of Object.entries(suite.checks)) {
    if (
      !Object.hasOwn(suite.cases, id) ||
      !checks.length ||
      new Set(checks).size !== checks.length ||
      checks.some((key) => !Object.hasOwn(validators, key))
    ) {
      throw new Error("Unexpected checks for " + id);
    }
  }
}

function checkSite(suite: Suite, site: SiteInfo) {
  for (const [key, value] of Object.entries({
    ...suite.general,
    generator: suite.generator,
    lang: suite.lang,
  })) {
    if (site.general[key] !== value) {
      throw new Error("siteinfo: expected " + key + " = " + value + ", got " + site.general[key]);
    }
  }
  if (!site.skins.some(({ code, unusable }) => code === suite.skin && !unusable)) {
    throw new Error("Skin unavailable: " + suite.skin);
  }
  for (const [name, version] of Object.entries(suite.extensions)) {
    const extension = site.extensions.find((item) => item.name === name);
    if (!extension || (extension.version ?? null) !== version) {
      throw new Error("Missing or incompatible extension: " + name);
    }
  }
}

/** 仅录制不依赖站点模板与真实文件的空站点。 */
export async function record(apiUrl: string, suite: Suite, historical: Record<string, string>) {
  checkSuites(suite, historical);
  async function request(context: string, params: Record<string, string>) {
    const response = await fetch(apiUrl, {
      method: "POST",
      body: new URLSearchParams({
        ...params,
        format: "json",
        formatversion: "2",
        uselang: suite.lang,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(context + ": HTTP " + response.status);
    const payload = await response.json();
    if (payload.error || payload.warnings) {
      throw new Error(context + ": " + (payload.error?.info ?? JSON.stringify(payload.warnings)));
    }
    return payload;
  }

  const { query: site } = await request("siteinfo", {
    action: "query",
    meta: "siteinfo",
    siprop: "general|skins|extensions",
  });
  checkSite(suite, site);

  async function capture(id: string, text: string, checks: string[]) {
    const source = { text, title: suite.pageName };
    // MediaWiki 1.43 使用布尔参数 parsoid 切换引擎，省略它才使用 PHP 解析器。
    const { parse } = await request(id, {
      ...source,
      action: "parse",
      contentmodel: "wikitext",
      prop: [
        "text",
        "templates",
        "images",
        ...checks.filter((key) => key === "categories" || key === "links"),
      ].join("|"),
      disablelimitreport: "1",
      disableeditsection: "1",
      useskin: suite.skin,
    });
    if (parse.title !== source.title || !Array.isArray(parse.templates) || parse.templates.length) {
      throw new Error(id + ": unexpected page title or template dependency");
    }
    const body = /^<div class="mw-content-ltr mw-parser-output"[^>]*>([\s\S]*)<\/div>\n?$/u.exec(
      parse.text,
    )?.[1];
    if (body === undefined || /class="mw-headline"/u.test(body)) {
      throw new Error(id + ": expected PHP output with modern heading DOM");
    }
    if (!Array.isArray(parse.images) || (parse.images.length && !checks.includes("images"))) {
      throw new Error(id + ": unexpected file dependency");
    }
    const fields: Record<string, unknown> = {};
    if (checks.includes("links")) {
      fields.links = parse.links?.map((link: { title: unknown }) => link?.title);
    }
    if (checks.includes("images")) fields.images = parse.images;
    if (checks.includes("categories")) {
      fields.categories = parse.categories?.map((row: { category: unknown; sortkey: unknown }) => ({
        category: row?.category,
        sortkey: row?.sortkey,
      }));
    }
    const evidence = checkEvidence(
      id,
      checks.filter((key) => key !== "expanded"),
      fields,
    );
    if (checks.includes("expanded")) {
      const { expandtemplates } = await request(id, {
        ...source,
        action: "expandtemplates",
        prop: "wikitext",
      });
      evidence.expanded = expandtemplates?.wikitext;
      checkField(id, "expanded", evidence.expanded);
    }
    if (evidence.images?.length) {
      const { query } = await request(id, {
        action: "query",
        prop: "imageinfo",
        titles: evidence.images.map((name) => "File:" + name).join("|"),
      });
      // imageinfo 会调整顺序，标题使用站点的文件命名空间和空格。每个请求的文件只能匹配一次。
      const remaining = new Set(evidence.images);
      const pages: unknown = query?.pages;
      if (
        !Array.isArray(pages) ||
        pages.length !== evidence.images.length ||
        !pages.every((page) => {
          if (page?.ns !== 6 || page.missing !== true || page.imagerepository !== "") return false;
          const title = page.title;
          const colon = typeof title === "string" ? title.indexOf(":") : -1;
          return colon > 0 && remaining.delete(title.slice(colon + 1).replaceAll(" ", "_"));
        })
      ) {
        throw new Error(id + ": expected missing files on an empty site");
      }
    }
    return { html: body.replace(/\n?$/u, "\n"), evidence };
  }

  const files = new Map<string, string>();
  for (const [id, text] of Object.entries(suite.cases)) {
    const checks = suite.checks[id] ?? [];
    // oxlint-disable-next-line no-await-in-loop -- 依次请求站点，任何一次失败均丢弃整组结果。
    const { html, evidence } = await capture(id, text, checks);
    files.set(id + ".html", html);
    if (checks.length) files.set(id + ".json", JSON.stringify(evidence, null, 2) + "\n");
  }
  return files;
}
