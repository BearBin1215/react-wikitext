// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import fixtures from "../fixtures/mediawiki/cases.json";
import { checkEvidence, checkSuites, record } from "../fixtures/mediawiki/recording";

const api = "https://example.invalid/w/api.php";
const suite = {
  ...fixtures,
  pageName: "Test page",
  cases: { self: "[[Test page]]", branch: "{{#if:1|[[A]]}}" },
  checks: { branch: ["expanded", "links"] },
};
const site = {
  general: { ...suite.general, generator: suite.generator, lang: suite.lang },
  extensions: Object.entries(suite.extensions).map(([name, version]) => ({
    name,
    version: version ?? undefined,
  })),
  skins: [{ code: suite.skin }],
};
const parsed = {
  title: suite.pageName,
  text: '<div class="mw-content-ltr mw-parser-output" lang="zh" dir="ltr"><p>text</p></div>',
  templates: [],
  images: [],
  links: [{ title: "A", exists: false }],
};

function responses(...payloads: unknown[]) {
  const requests: Record<string, string>[] = [];
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    requests.push(Object.fromEntries(options.body as URLSearchParams));
    return Response.json(payloads.shift());
  });
  return requests;
}

afterEach(() => vi.unstubAllGlobals());

describe("离线证据", () => {
  it.each([
    ["links", null],
    ["links", "A"],
    ["images", [false]],
    ["categories", null],
    ["categories", [{ category: "Example" }]],
    ["expanded", 0],
  ] as const)("拒绝损坏的 %s 字段 %#", (key, value) => {
    expect(() => checkEvidence("sample", [key], { [key]: value })).toThrow(/sample/u);
  });

  it("区分空结果、未声明检查和缺失证据", () => {
    const evidence = { expanded: "", links: [] };
    expect(checkEvidence("sample", ["links", "expanded"], evidence)).toEqual(evidence);
    expect(() => checkEvidence("sample", ["links"], evidence)).toThrow(/sample/u);
    expect(() => checkEvidence("sample", ["links"], {})).toThrow(/sample/u);
  });
});

describe("站点录制", () => {
  it("使用清单中的页名和皮肤，只为指定样本获取额外证据", async () => {
    const requests = responses(
      { query: site },
      { parse: parsed },
      { parse: parsed },
      { expandtemplates: { wikitext: "[[A]]" } },
    );
    const files = await record(api, suite, {});
    expect(requests.map(({ action }) => action)).toEqual([
      "query",
      "parse",
      "parse",
      "expandtemplates",
    ]);
    expect(requests[1]).toMatchObject({
      title: suite.pageName,
      useskin: suite.skin,
      uselang: suite.lang,
      prop: "text|templates|images",
    });
    expect(requests[1]).not.toHaveProperty("parsoid");
    expect(requests[2]).toMatchObject({
      title: suite.pageName,
      text: suite.cases.branch,
      prop: "text|templates|images|links",
    });
    expect(requests[3]).toMatchObject({
      title: suite.pageName,
      text: suite.cases.branch,
      prop: "wikitext",
    });
    expect(files.get("self.html")).toBe("<p>text</p>\n");
    expect(files.has("self.json")).toBe(false);
    expect(JSON.parse(files.get("branch.json")!)).toEqual({ expanded: "[[A]]", links: ["A"] });
  });

  it("阻止覆盖其他组的结果或混用解析引擎", () => {
    expect(() => checkSuites(suite, { self: "another site" })).toThrow(/conflicting/u);
    expect(() => checkSuites({ ...suite, engine: "parsoid" }, {})).toThrow(/PHP/u);
  });

  it.each<Record<string, string[]>>([
    { missing: ["links"] },
    { branch: ["links", "links"] },
    { branch: ["toString"] },
  ])("拒绝不存在的用例、重复或未知的检查项 %#", (checks) => {
    expect(() => checkSuites({ ...suite, checks }, {})).toThrow(/checks/u);
  });

  it.each([
    { general: { ...site.general, lang: "en" } },
    { general: { ...site.general, scriptpath: "" } },
    { skins: [{ code: suite.skin, unusable: true }] },
    { extensions: site.extensions.filter(({ name }) => name !== "Cite") },
    { extensions: site.extensions.map((item) => ({ ...item, version: "unknown" })) },
  ])("环境不一致时在首条解析请求前退出 %#", async (changed) => {
    const requests = responses({ query: { ...site, ...changed } });
    await expect(record(api, suite, {})).rejects.toThrow(/siteinfo|Skin|extension/u);
    expect(requests).toHaveLength(1);
  });

  it.each([
    { warnings: { main: { warnings: "unsupported parameter" } } },
    { error: { info: "invalid name" } },
    { parse: { ...parsed, title: "API" } },
    {
      parse: {
        ...parsed,
        text: parsed.text.replace("text", '<span class="mw-headline">text</span>'),
      },
    },
    { parse: { ...parsed, templates: [{ title: "Template:Changed" }] } },
    { parse: { ...parsed, links: [{}] } },
  ])("后续响应错误时不返回部分结果 %#", async (failure) => {
    responses({ query: site }, { parse: parsed }, failure);
    await expect(record(api, suite, {})).rejects.toThrow(/branch/u);
  });

  const imageSuite = {
    ...suite,
    cases: { image: "[[File:A B.png]][[File:C.png]]" },
    checks: { image: ["images"] },
  };
  const first = { ns: 6, title: "File:A B.png", missing: true, imagerepository: "" };
  const second = { ...first, title: "File:C.png" };

  function imageResponses(pages: unknown[]) {
    return responses(
      { query: site },
      { parse: { ...parsed, images: ["A_B.png", "C.png"] } },
      { query: { pages } },
    );
  }

  it("按文件身份核对缺失状态，允许站点调整顺序并把下划线换成空格", async () => {
    const requests = imageResponses([second, first]);
    const files = await record(api, imageSuite, {});
    expect(requests[2]).toMatchObject({ prop: "imageinfo", titles: "File:A_B.png|File:C.png" });
    expect(JSON.parse(files.get("image.json")!)).toEqual({ images: ["A_B.png", "C.png"] });
  });

  it.each([
    { ...first, imagerepository: "local", missing: false },
    { ...first, title: "File:Other.png" },
    { ...first, ns: 0 },
    second,
  ])("拒绝真实文件、错配或重复的缺失文件证据 %#", async (invalid) => {
    imageResponses([invalid, second]);
    await expect(record(api, imageSuite, {})).rejects.toThrow(/missing files/u);
  });
});
