import { describe, expect, it } from "vitest";
import { createMediaWikiConfig } from "react-wikitext/configs";
import { createWikiparser, createWikitextParser, type WikitextParser } from "react-wikitext/parse";
import { compileWikitext } from "../helpers/expand";

function createAdapterParser(extensionTags?: string[]) {
  const base = createWikiparser({ config: createMediaWikiConfig({ ext: extensionTags }) });
  return createWikitextParser({
    name: "adapter",
    version: "1",
    extensionTags,
    parse: (source) => base.compile(source).syntax,
  });
}

async function transclude(template: string, parser?: WikitextParser) {
  const result = await compileWikitext("{{T}}", { parser, templates: { "Template:T": template } });
  expect(result.stats.providerRequests).toBe(1);
  expect(result.status).toBe("complete");
  return result.snapshot.source;
}

describe("extension scopes during transclusion", () => {
  it.each(["nowiki", "choose", "pre", "gallery"])(
    "protects both inclusion markers and calls in %s",
    async (name) => {
      const template = `a<${name}>File:X.png|<onlyinclude>{{Unused}}</onlyinclude></${name}>b`;
      const parser = createWikiparser({ config: createMediaWikiConfig({ ext: [name] }) });
      expect(await transclude(template, parser)).toBe(template);
    },
  );

  it("uses the site extension list captured when creating the parser", async () => {
    const config = createMediaWikiConfig({ ext: ["Site-Code"] });
    const parser = createWikiparser({ config });
    config.ext.length = 0;
    const template = "a<Site-Code><onlyinclude>{{Unused}}</onlyinclude></SITE-CODE >b";
    expect(await transclude(template, parser)).toBe(template);
  });

  it("distinguishes missing, empty and configured adapter extension lists", async () => {
    const fallback = createAdapterParser();
    const disabled = createAdapterParser([]);
    const tags = ["site-code"];
    const configured = createAdapterParser(tags);
    tags.length = 0;
    expect(new Set([fallback.key, disabled.key, configured.key]).size).toBe(3);
    const nowiki = "<nowiki><noinclude>{{Unused}}</noinclude></nowiki>";
    const siteCode = "<site-code><noinclude>{{Unused}}</noinclude></site-code>";
    expect(await transclude(nowiki, fallback)).toBe(nowiki);
    expect(await transclude(nowiki, disabled)).toBe("<nowiki></nowiki>");
    expect(await transclude(siteCode, configured)).toBe(siteCode);
  });

  it("rejects sparse extension lists from adapters and standalone parsers", async () => {
    const base = createWikiparser();
    const extensionTags: string[] = [];
    extensionTags.length = 1;
    expect(() =>
      createWikitextParser({
        name: "adapter",
        version: "1",
        extensionTags,
        parse: (source) => base.compile(source).syntax,
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_CONFIG" }));
    await expect(compileWikitext("", { parser: { ...base, extensionTags } })).rejects.toMatchObject(
      {
        code: "INCOMPATIBLE_PARSER",
      },
    );
  });

  it.each(["nowiki", "pre", "gallery"])(
    "filters controls and evaluates calls when %s is disabled",
    async (name) => {
      const parser = createWikiparser({ config: createMediaWikiConfig({ ext: [] }) });
      const body = "<noinclude>{{Unused}}</noinclude>{{lc:X}}";
      expect(await transclude(`<${name}>${body}</${name}>`, parser)).toBe(`<${name}>x</${name}>`);
    },
  );

  it.each(["ref", "poem", "indicator", "references"])(
    "filters and expands the body but leaves attributes literal in %s",
    async (name) => {
      const open = `<${name} name="{{Unused}}">`;
      const close = `</${name}>`;
      const body = "<noinclude>{{Unused}}</noinclude>{{lc:X}}";
      expect(await transclude(open + body + close)).toBe(open + "x" + close);
    },
  );

  it.each(["<Site-Code/>", "{{#tag:Site-Code|x}}", "<meta/>", "<link/>"])(
    "uses fragment identity only for enabled raw extensions in %s",
    async (value) => {
      const text = `{{#ifeq:${value}|${value}|same|different}}`;
      const parser = createWikiparser({
        config: createMediaWikiConfig({ ext: ["site-code", "meta", "link"] }),
      });
      expect(await transclude(text, parser)).toBe("different");
      expect(await transclude(text)).toBe("same");
    },
  );

  it.each(["site-code id=x", "site-code><br"])("rejects an invalid #tag name %s", async (name) => {
    const source = `{{#tag:${name}|{{Unused}}|title={{Unused}}}}`;
    const { status, snapshot, stats } = await compileWikitext(source);
    expect(stats.providerRequests).toBe(0);
    expect(status).toBe("partial");
    expect(snapshot.source).toBe(source);
    expect(snapshot.diagnostics).toMatchObject([{ code: "UNSUPPORTED_CALL" }]);
  });

  it("skips invalid #tag attributes before requesting templates or counting output", async () => {
    const source = '{{#tag: b |x|bad key={{Unused}}|bad{{lc:!}}={{Unused}}|!=""""| title =ok}}';
    const expected = '<b title="ok">x</b>';
    const { status, snapshot, stats } = await compileWikitext(source, {
      budget: { maxExpandedLength: expected.length + 1 },
    });
    expect(stats.providerRequests).toBe(0);
    expect(status).toBe("complete");
    expect(snapshot.source).toBe(expected);
  });
});

describe("inclusion marker boundaries", () => {
  it.each([
    "a<nowiki <!--x--> /><noinclude>{{Unused}}</noinclude><nowiki>x</nowiki>b",
    "a<nowiki <noinclude>{{Unused}}</noinclude></nowiki>b",
  ])("protects the raw body from the first > in %s", async (template) => {
    expect(await transclude(template)).toBe(template);
  });

  it.each([
    ["a<noinclude>n</noinclude>b<includeonly>i</includeonly>c", "abic"],
    ["<includeonly>a<noinclude>b</noinclude>c</includeonly>", "ac"],
    ["a<noinclude/>b<includeonly/>c", "abc"],
    ["a<noinclude>b", "a"],
    ["a<noinclude>b<noinclude>c</noinclude>d</noinclude>e", "ad</noinclude>e"],
    ["a< noinclude>b", "a< noinclude>b"],
    ["a<noinclude>x</noinclude/>b", "a"],
    ["x<onlyinclude>o1</onlyinclude>y<onlyinclude>o2</onlyinclude>z", "o1o2"],
    ["<onlyinclude>x<onlyinclude>y</onlyinclude>z</onlyinclude>", "x<onlyinclude>y"],
    [
      "<!--<noinclude>c</noinclude>--><nowiki><noinclude>n</noinclude></nowiki><noinclude>d</noinclude>e",
      "<!--<noinclude>c</noinclude>--><nowiki><noinclude>n</noinclude></nowiki>e",
    ],
    ["<onlyinclude><noinclude>{{Missing}}</noinclude></onlyinclude>", ""],
    ["<onlyinclude><includeonly/></onlyinclude>", ""],
    ["<noinclude><onlyinclude>x<includeonly>y</includeonly></onlyinclude></noinclude>", "xy"],
    ["<noinclude>x<onlyinclude>1</noinclude>2</onlyinclude>b", "1</noinclude>2"],
    ["<onlyinclude>a<noinclude>x</onlyinclude>1</noinclude>2", "a2"],
    ["a<onlyinclude>x</onlyinclude>c<onlyinclude>y", "xy"],
    ["a</onlyinclude>b<onlyinclude>c", "a</onlyinclude>b<onlyinclude>c"],
    ["a<ONLYINCLUDE>1</ONLYINCLUDE>b", "a<ONLYINCLUDE>1</ONLYINCLUDE>b"],
    ["a<onlyinclude x>1</onlyinclude>b", "a<onlyinclude x>1</onlyinclude>b"],
    ["a<noinclude>x</noinclude invalid>b", "a"],
    ["a<noinclude/not>x</noinclude>b", "a<noinclude/not>x</noinclude>b"],
    ["a<NOINCLUDE>x</NoInclude >b<IncludeOnly>y</INCLUDEONLY>", "aby"],
    ["a<!--<onlyinclude>1</onlyinclude>", "a<!--<onlyinclude>1</onlyinclude>"],
    [
      "<pre/><noinclude>x</noinclude><PRE><includeonly>1</includeonly></pre >",
      "<pre/><PRE><includeonly>1</includeonly></pre >",
    ],
    ["a<nowiki><noinclude>x</noinclude>b", "a<nowiki>b"],
    ["a<noinclude <!--x--> />b", "a"],
    ["a<includeonly>ok</includeonly bad>b", "aokb"],
    ["a<includeonly>ok</includeonly/>b", "aokb"],
    ["a<noinclude><nowiki></noinclude>b</nowiki>c", "ab</nowiki>c"],
    ["a<noinclude>x</noinclude bad </noinclude>ok", "aok"],
    ["a<onlyinclude attr=<noinclude>{{Unused}}</noinclude>b", "a<onlyinclude attr=b"],
    ["a<ref><noinclude>{{Unused}}</ref>{{lc:X}}", "a<ref></ref>x"],
    ["a<noinclude><!--</noinclude><noinclude>{{Unused}}</noinclude>b", "ab"],
    ["<nowiki/n>{{lc:X}}</nowiki>", "<nowiki/n>x</nowiki>"],
    ["<nowiki\u00a0>{{lc:X}}</nowiki>", "<nowiki\u00a0>x</nowiki>"],
    ["<nowiki>{{lc:X}}</nowiki\u00a0>", "<nowiki>x</nowiki\u00a0>"],
    ["</nowiki><nowiki><noinclude>{{Unused}}</noinclude>\n{{lc:X}}", "</nowiki><nowiki>\nx"],
    ["<ref><!--</ref><noinclude>{{Unused}}</noinclude>{{lc:X}}", "<ref><!--</ref>x"],
    [
      "<poem><nowiki></poem><noinclude>{{Unused}}</noinclude></nowiki>{{lc:X}}",
      "<poem><nowiki></poem></nowiki>x",
    ],
  ])("filters the selected template content of %s", async (template, expected) => {
    expect(await transclude(template)).toBe(expected);
  });

  it("counts the second > after the includeonly marker against the source limit", async () => {
    const templates = { "Template:T": "a<includeonly <!--x-->>bcd</includeonly>e" };
    const compile = (maxSourceLength: number) =>
      compileWikitext("{{T}}", {
        templates,
        parseOptions: { maxSourceLength },
        failureMode: "throw",
      });
    expect((await compile(6)).snapshot.source).toBe("a>bcde");
    await expect(compile(5)).rejects.toMatchObject({
      code: "TEMPLATE_PARSE_FAILED",
      cause: { code: "SOURCE_TOO_LONG" },
    });
  });

  it("keeps include boundaries between self-closing and paired raw tags", async () => {
    const result = await compileWikitext("{{#if:{{T}}|{{T}}|no}}", {
      templates: { "Template:T": "<nowiki/><noinclude>{{Hidden}}</noinclude><nowiki>x</nowiki>" },
    });
    expect(result.status).toBe("complete");
    expect(result.snapshot.source).toBe("<nowiki/><nowiki>x</nowiki>");
  });

  it("does not filter include tags in the original page", async () => {
    const source = "a<noinclude>n</noinclude>b<includeonly>i</includeonly>c";
    expect((await compileWikitext(source)).snapshot.source).toBe(source);
  });
});
