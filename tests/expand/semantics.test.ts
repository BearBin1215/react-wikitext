import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getSpanText } from "@/ast";
import { MEDIAWIKI_CONFIG } from "@/configs";
import { normalizeConfig } from "@/configs/config";
import { compileWikitext, type TestCompileOptions, templateProvider } from "../helpers/expand";

interface NodeParser {
  templates: Map<string, string>;
  parse(
    source: string,
    include: boolean,
    maxStage: number,
    config: unknown,
    page: string,
  ): { expand(): { toString(): string } };
}

const require = createRequire(import.meta.url);
const Parser = (require("wikiparser-node") as { default: NodeParser }).default;

const TEMPLATES: Record<string, string> = {
  "Template:Echo": "{{{1}}}",
  "Template:EchoAll": "1=[{{{1|}}}] 2=[{{{2|}}}] a=[{{{a|}}}] x=[{{{x|}}}]",
  "Template:WsAnon": "[{{{1|}}}]",
  "Template:WsNamed": "[{{{x|}}}]",
  "Template:Default": "{{{x|fallback}}}",
  "Template:DefaultNested": "{{{x|{{Inner|d}}}}}",
  "Template:Inner": "inner({{{1|}}})",
  "Template:Pass": "{{Inner|{{{1}}}}}",
  "Template:Set": "{{EchoAll|{{{key|1}}}=value}}",
  "Template:KV": "{{{a=b}}}",
  "Template:List": "* item",
  "Template:Table": "{|\n| cell\n|}",
  "Template:Head": "==H==",
  "Template:CommentList": "<!--c-->*x",
  "Template:ArgBody": "x{{{1}}}",
  "Template:Body": "body",
  "Template:Keyed": "{{{k}}}",
  "Template:Two": "[{{{1}}}] [{{{b}}}]",
  "Template:RelA": "{{ {{{1|/sub}}} }}",
  "Template:RelB": "{{ {{{1|/sub}}} }}",
  "Template:RelA/sub": "A",
  "Template:RelB/sub": "B",
  "Template:Include": "a<noinclude>n</noinclude>b<includeonly>i</includeonly>c",
  "Template:MixedInclude": "<includeonly>a<noinclude>b</noinclude>c</includeonly>",
  "Template:OpenNoinclude": "a<noinclude>b",
  "Template:NestedNoinclude": "a<noinclude>b<noinclude>c</noinclude>d</noinclude>e",
  "Template:OnlyInNoinclude": "a<noinclude>b<onlyinclude>c</onlyinclude>d</noinclude>e",
  "Template:SpaceTag": "a< noinclude>b",
  "Template:InvalidClose": "a<noinclude>x</noinclude/>b",
  "Template:SelfClosing": "a<noinclude/>b<includeonly/>c",
  "Template:Only": "x<onlyinclude>o1</onlyinclude>y<onlyinclude>o2</onlyinclude>z",
  "Template:Protection":
    "<!--<noinclude>c</noinclude>--><nowiki><noinclude>n</noinclude></nowiki><noinclude>d</noinclude>e",
  "Template:Wrap": "a{{Missing}}b",
  "Template:Outer": "[{{{p}}}]",
  "Template:Mixed": "<includeonly>a<noinclude>b</noinclude>c</includeonly>",
  "Template:NestedOnly": "<onlyinclude>x<onlyinclude>y</onlyinclude>z</onlyinclude>",
  "Template:MultipleOnly": "<onlyinclude>a</onlyinclude>x<onlyinclude>b</onlyinclude>",
};

beforeAll(() => {
  for (const [title, source] of Object.entries(TEMPLATES)) {
    Parser.templates.set(title, source);
  }
});
afterAll(() => Parser.templates.clear());

function oracleExpand(source: string): string {
  return Parser.parse(source, false, 11, normalizeConfig(MEDIAWIKI_CONFIG), "Demo")
    .expand()
    .toString();
}

// 固定期望定义本库语义，上游结果用于同时检查兼容性。
const AGREED_FIXTURES = [
  ["{{Echo|a}}", "a"],
  ["{{Echo|a{{!}}b}}", "a|b"],
  ["{{Echo|first|1=second}}", "second"],
  ["{{Echo|1=first|second}}", "second"],
  ["line\n{{List}}", "line\n* item"],
  ["{{Outer|p={{Inner|x}}}}", "[inner(x)]"],
  ["{{Default}}", "fallback"],
  ["{{Default|x=}}", ""],
  ["{{Default|x=1}}", "1"],
  ["{{#if:1|ok|no}}", "ok"],
  ["{{#if: |a|b}}", "b"],
  ["{{#if:&nbsp;|a|b}}", "a"],
  ["{{#if:&#32;|a|b}}", "a"],
  ["{{#if:<nowiki></nowiki>|a|b}}", "b"],
  ["{{#ifeq:01|1|y|n}}", "y"],
  ["{{#iferror:fine|err|ok}}", "ok"],
  ["{{#iferror:fine|err}}", "fine"],
  ['{{#iferror:<nowiki><span class="error">x</span></nowiki>|err|ok}}', "ok"],
  ["{{#switch:a|a|b|c}}", "c"],
  ["{{#switch:a|a|b|c=C}}", "C"],
  ["{{#switch:a|a|b|#default=d}}", "d"],
  ["{{#switch:x|a|b}}", "b"],
  ["{{#switch:a|a}}", "a"],
  ["{{#switch:a|a|{{Missing}}=b}}", "b"],
  ["{{#switch:x|{{Missing}}|y}}", "y"],
  ["{{#switch:x|{{Missing}}|#default|d}}", "d"],
  ["{{#iferror:x<nowiki>y</nowiki>}}", "x<nowiki>y</nowiki>"],
  ["{{#iferror:<nowiki>x</nowiki>}}", "<nowiki>x</nowiki>"],
  ["{{#expr:-2^2}}", "4"],
  ["{{#expr:1 = 1}}", "1"],
  ["{{Mixed}}", "ac"],
  ["{{OpenNoinclude}}", "a"],
  ["{{NestedNoinclude}}", "ad</noinclude>e"],
  ["{{OnlyInNoinclude}}", "c"],
  ["{{SpaceTag}}", "a< noinclude>b"],
  ["{{InvalidClose}}", "a"],
  ["{{NestedOnly}}", "x<onlyinclude>y"],
  ["{{MultipleOnly}}", "ab"],
  ["prefix{{Head}}", "prefix\n==H=="],
  ["{{ArgBody|* item}}", "x* item"],
  ["{{ArgBody|{{List}}}}", "x\n* item"],
  ["{{ArgBody|{{Head}}}}", "x\n==H=="],
  ["{{!}}{{=}}", "|="],
] as const;

describe("agreed expansion semantics", () => {
  it("matches literal expectations and the upstream oracle", async () => {
    await Promise.all(
      AGREED_FIXTURES.map(async ([source, expected]) => {
        const result = await expand(source);
        expect(result.snapshot.source, source).toBe(expected);
        expect(oracleExpand(source), source).toBe(expected);
      }),
    );
  });
});

describe("pure parser functions", () => {
  it("evaluates arithmetic, precedence and functions", async () => {
    expect((await expand("{{#expr:1 + 2 * 3}}")).snapshot.source).toBe("7");
    expect((await expand("{{#expr:1 / 4 round 2}}")).snapshot.source).toBe("0.25");
    expect((await expand("{{#expr:1.4 + 1.4 round 0}}")).snapshot.source).toBe("3");
    expect((await expand("{{#expr:2^3^2}}")).snapshot.source).toBe("64");
    expect((await expand("{{#expr:2e3}}")).snapshot.source).toBe("2000");
    expect((await expand("{{#expr:5 div 2}}")).snapshot.source).toBe("2.5");
    expect((await expand("{{#expr:5 fmod 2}}")).snapshot.source).toBe("1");
    expect((await expand("{{#expr:123 round -1}}")).snapshot.source).toBe("120");
    expect((await expand("{{#ifexpr:3 > 2|yes|no}}")).snapshot.source).toBe("yes");
    expect((await expand("{{#expr:1 and 2 or 0}}")).snapshot.source).toBe("1");
    expect((await expand("{{#expr:not 0}}")).snapshot.source).toBe("1");
    expect((await expand("{{#expr:pi > 3}}")).snapshot.source).toBe("1");
  });

  it("keeps the compact number format and reports expression errors", async () => {
    expect((await expand("{{#expr:1 / 3}}")).snapshot.source).toBe("0.33333333333333");
    expect((await expand("{{#expr:0.1 + 0.2}}")).snapshot.source).toBe("0.3");
    const failed = await Promise.all(
      ["{{#expr:1 / 0}}", "{{#expr:1e300 * 1e300}}", "{{#expr:5 % 2}}"].map((source) =>
        expand(source),
      ),
    );
    for (const result of failed) {
      expect(result.status).toBe("partial");
      expect(result.snapshot.diagnostics.map((entry) => entry.code)).toContain("EXPRESSION_ERROR");
    }
  });

  it("supports common string functions", async () => {
    expect((await expand("{{#len:abcd}}")).snapshot.source).toBe("4");
    expect((await expand("{{#sub:abcdef|2|3}}")).snapshot.source).toBe("cde");
    expect((await expand("{{#replace:a-b-c|-|_}}")).snapshot.source).toBe("a_b_c");
    expect((await expand("{{#titleparts:A/B/C|2|1}}")).snapshot.source).toBe("A/B");
    expect((await expand("{{#titleparts:A/B/C|0|2}}")).snapshot.source).toBe("B/C");
    expect((await expand("{{#padleft:7|3|0}}")).snapshot.source).toBe("007");
    expect((await expand("{{#uc:abc}}")).snapshot.source).toBe("ABC");
    expect((await expand("{{#urlencode:a b}}")).snapshot.source).toBe("a%20b");
  });

  it("supports #tag", async () => {
    expect((await expand("{{#tag:poem|x|class=y}}")).snapshot.source).toBe(
      '<poem class="y">x</poem>',
    );
  });

  it("keeps unsupported functions as diagnostics", async () => {
    const expanded = await expand("{{#invoke:Mod|fn}}");
    expect(expanded.snapshot.source).toBe("{{#invoke:Mod|fn}}");
    expect(expanded.snapshot.diagnostics.map((entry) => entry.code)).toContain("UNSUPPORTED_CALL");
  });
});

async function expand(source: string, options: Partial<TestCompileOptions> = {}) {
  return compileWikitext(source, { templates: TEMPLATES, ...options });
}

describe("template parameters", () => {
  it("applies last-wins order for named and anonymous parameters", async () => {
    expect((await expand("{{EchoAll|first|1=second}}")).snapshot.source).toBe(
      "1=[second] 2=[] a=[] x=[]",
    );
    expect((await expand("{{EchoAll|1=first|second}}")).snapshot.source).toBe(
      "1=[second] 2=[] a=[] x=[]",
    );
    expect((await expand("{{EchoAll|a|b|a=c|d}}")).snapshot.source).toBe("1=[a] 2=[b] a=[c] x=[]");
  });

  it("keeps anonymous whitespace and trims named keys and values", async () => {
    expect((await expand("{{WsAnon|  a  }}")).snapshot.source).toBe("[  a  ]");
    expect((await expand("{{WsNamed| x =  v  }}")).snapshot.source).toBe("[v]");
  });

  it("distinguishes provided empty values from missing values", async () => {
    expect((await expand("{{{x}}}")).snapshot.source).toBe("{{{x}}}");
    expect((await expand("{{{x|}}}")).snapshot.source).toBe("");
  });

  it("evaluates defaults only when the parameter is undefined", async () => {
    const get = vi.fn((title: string) => ({ title, source: TEMPLATES[title]! }));
    const provider = templateProvider(get);
    expect((await compileWikitext("{{DefaultNested}}", { provider })).snapshot.source).toBe(
      "inner(d)",
    );
    expect(get.mock.calls.map(([title]) => title)).toContain("Template:Inner");
    get.mockClear();
    expect(
      (await compileWikitext("{{DefaultNested|x=provided}}", { provider })).snapshot.source,
    ).toBe("provided");
    expect(get.mock.calls.map(([title]) => title)).toEqual(["Template:DefaultNested"]);
  });

  it("does not evaluate parameters that the template never reads", async () => {
    const get = vi.fn((title: string) =>
      title === "Template:Echo" ? { title, source: "ok" } : null,
    );
    expect(
      (await compileWikitext("{{Echo|{{Missing}}}}", { provider: templateProvider(get) })).snapshot
        .source,
    ).toBe("ok");
    expect(get.mock.calls.map(([title]) => title)).toEqual(["Template:Echo"]);
    const getBody = vi.fn((title: string) => ({ title, source: TEMPLATES[title]! }));
    expect(
      (await compileWikitext("{{Body|{{Missing}}=v}}", { provider: templateProvider(getBody) }))
        .snapshot.source,
    ).toBe("body");
    expect(getBody.mock.calls.map(([title]) => title)).toEqual(["Template:Body"]);
  });

  it("keeps {{!}} and {{=}} inside one parameter value", async () => {
    expect((await expand("{{KV|a{{=}}b=v}}")).snapshot.source).toBe("v");
  });
});

describe("scopes and dynamic names", () => {
  it("evaluates passed expressions in the caller scope", async () => {
    expect((await expand("{{Pass|v}}")).snapshot.source).toBe("inner(v)");
    expect((await expand("{{Pass}}")).snapshot.source).toBe("inner({{{1}}})");
  });

  it("resolves dynamic template names and parameter keys", async () => {
    expect((await expand("{{ {{{name|Inner}}} }}")).snapshot.source).toBe("inner()");
    const name = await expand("{{ {{{name}}} }}");
    expect(name.snapshot.source).toBe("{{ {{{name}}} }}");
    expect(name.snapshot.diagnostics.map((item) => item.code)).toEqual(["UNRESOLVED_DEPENDENCY"]);
    expect((await expand("{{Set}}")).snapshot.source).toBe("1=[value] 2=[] a=[] x=[]");
    expect((await expand("{{Set|key=a}}")).snapshot.source).toBe("1=[] 2=[] a=[value] x=[]");
    const keyed = await expand("{{Keyed|{{Missing}}=v}}");
    expect(keyed.snapshot.source).toBe("{{{k}}}");
    expect(keyed.status).toBe("partial");
    expect(keyed.snapshot.diagnostics.map((item) => item.code)).toEqual([
      "TEMPLATE_NOT_FOUND",
      "UNRESOLVED_DEPENDENCY",
    ]);
    const partial = await expand("{{Two|1=v|{{Missing}}=x}}");
    expect(partial.snapshot.source).toBe("[v] [{{{b}}}]");
    expect(oracleExpand("{{Two|1=v|{{Missing}}=x}}")).toBe(partial.snapshot.source);
    expect(partial.snapshot.diagnostics.map((item) => item.code)).toEqual([
      "TEMPLATE_NOT_FOUND",
      "UNRESOLVED_DEPENDENCY",
    ]);
  });

  it("normalizes relative titles per calling template", async () => {
    expect((await expand("{{RelA}}{{RelB}}")).snapshot.source).toBe("AB");
  });
});

describe("parser functions", () => {
  it("evaluates #if conditions by trimmed text", async () => {
    expect((await expand("{{#if:0|a|b}}")).snapshot.source).toBe("a");
    expect((await expand("{{#if:1|ok|{{Missing}}}}")).snapshot.source).toBe("ok");
    expect((await expand("{{#if:{{Missing}}|ok|no}}")).snapshot.source).toBe(
      "{{#if:{{Missing}}|ok|no}}",
    );
  });

  it("compares #ifeq numerically and textually", async () => {
    expect((await expand("{{#ifeq:a|a|y|n}}")).snapshot.source).toBe("y");
    expect((await expand("{{#ifeq:a|A|y|n}}")).snapshot.source).toBe("n");
    expect((await expand("{{#ifeq:1|2|y}}")).snapshot.source).toBe("");
  });

  it("supports #switch matching, fall-through and defaults", async () => {
    expect((await expand("{{#switch:a|x|y|a|z|#default=d}}")).snapshot.source).toBe("d");
    expect((await expand("{{#switch:a|a=b|#default=d}}")).snapshot.source).toBe("b");
    expect((await expand("{{#switch:a|#default=d}}")).snapshot.source).toBe("d");
    expect((await expand("{{#switch:x|#default|d}}")).snapshot.source).toBe("d");
    const lazy = await expand("{{#switch:a|a=b|{{Missing}}}}");
    expect(lazy.snapshot.source).toBe("b");
    expect(lazy.status).toBe("complete");
    expect(lazy.snapshot.diagnostics).toEqual([]);
    const dependency = await expand("{{#switch:{{Missing}}|a|b}}");
    expect(dependency.snapshot.source).toBe("{{#switch:{{Missing}}|a|b}}");
    expect(dependency.snapshot.diagnostics.map((item) => item.code)).toEqual([
      "TEMPLATE_NOT_FOUND",
      "UNRESOLVED_DEPENDENCY",
    ]);
  });

  it("does not evaluate unselected function branches", async () => {
    const result = await expand("{{#if: |{{Missing}}|ok}}");
    expect(result.snapshot.source).toBe("ok");
    expect(result.status).toBe("complete");
    expect(result.snapshot.diagnostics).toEqual([]);
  });

  it("ignores comments and raw extensions in conditions", async () => {
    expect((await expand("{{#if:<!--x-->|a|b}}")).snapshot.source).toBe("b");
    expect((await expand("{{#if:1|<nowiki><!--x--></nowiki>|no}}")).snapshot.source).toBe(
      "<nowiki><!--x--></nowiki>",
    );
  });

  it("detects error markers in #iferror", async () => {
    expect(
      (await expand('{{#iferror:<strong class="error">x</strong>|err|ok}}')).snapshot.source,
    ).toBe("err");
  });

  it("expands {{!}} and {{=}} as magic words", async () => {
    expect((await expand("a{{!}}b{{=}}c")).snapshot.source).toBe("a|b=c");
  });
});

describe("include filtering", () => {
  it("removes noinclude content and strips includeonly tags", async () => {
    expect((await expand("{{Include}}")).snapshot.source).toBe("abic");
    expect((await expand("{{MixedInclude}}")).snapshot.source).toBe("ac");
    expect((await expand("{{SelfClosing}}")).snapshot.source).toBe("abc");
  });

  it("keeps only onlyinclude segments when present", async () => {
    expect((await expand("{{Only}}")).snapshot.source).toBe("o1o2");
  });

  it("protects comments and nowiki from tag detection", async () => {
    expect((await expand("{{Protection}}")).snapshot.source).toBe(
      "<!--<noinclude>c</noinclude>--><nowiki><noinclude>n</noinclude></nowiki>e",
    );
  });

  it("does not filter include tags in the original page", async () => {
    const source = "a<noinclude>n</noinclude>b<includeonly>i</includeonly>c";
    expect((await expand(source)).snapshot.source).toBe(source);
  });
});

describe("implicit newlines", () => {
  it("inserts LF before structural output after text", async () => {
    expect((await expand("{{List}}")).snapshot.source).toBe("* item");
    expect((await expand("prefix{{Table}}")).snapshot.source).toBe("prefix\n{|\n| cell\n|}");
    expect((await expand("prefix{{CommentList}}")).snapshot.source).toBe("prefix\n<!--c-->*x");
  });

  it("applies the rule to parser function results", async () => {
    expect((await expand("prefix{{#if:1|* item}}")).snapshot.source).toBe("prefix\n* item");
  });

  it("does not apply the rule to argument substitution", async () => {
    expect((await expand("prefix{{ArgBody|* item}}")).snapshot.source).toBe("prefixx* item");
  });

  it("includes the inserted newline in the record range", async () => {
    const result = await expand("prefix{{List}}");
    expect(result.snapshot.source).toBe("prefix\n* item");
    expect(oracleExpand("prefix{{List}}")).toBe(result.snapshot.source);
    expect(
      result.snapshot.graph.invocations.filter((call) => call.parentId === undefined),
    ).toMatchObject([
      {
        kind: "template",
        name: "Template:List",
        start: 6,
        end: 14,
        outputs: [{ sourceId: result.snapshot.activeSourceId, start: 6, end: 13 }],
        status: "expanded",
      },
    ]);
  });
});

describe("records and diagnostics", () => {
  it("records top-level calls nested in other structures", async () => {
    const result = await expand("== {{Echo|a}} ==");
    expect(result.snapshot.source).toBe("== a ==");
    expect(
      result.snapshot.graph.invocations.filter((call) => call.parentId === undefined),
    ).toMatchObject([
      {
        kind: "template",
        name: "Template:Echo",
        start: 3,
        end: 13,
        outputs: [{ sourceId: result.snapshot.activeSourceId, start: 3, end: 4 }],
        status: "expanded",
      },
    ]);
  });

  it("records top-level argument references", async () => {
    const result = await expand("a{{{missing}}}b");
    expect(result.snapshot.source).toBe("a{{{missing}}}b");
    expect(
      result.snapshot.graph.invocations.filter((call) => call.parentId === undefined),
    ).toMatchObject([
      {
        kind: "argument",
        name: "missing",
        start: 1,
        end: 14,
        outputs: [{ sourceId: result.snapshot.activeSourceId, start: 1, end: 14 }],
        status: "preserved",
      },
    ]);
  });

  it("maps nested diagnostics to the top-level record range", async () => {
    const result = await expand("{{Wrap}}");
    expect(result.snapshot.source).toBe("a{{Missing}}b");
    expect(result.status).toBe("partial");
    expect(
      result.snapshot.graph.invocations.find((call) => call.parentId === undefined),
    ).toMatchObject({
      name: "Template:Wrap",
      start: 0,
      end: 8,
      outputs: [{ sourceId: result.snapshot.activeSourceId, start: 0, end: 13 }],
      status: "expanded",
    });
    const [expansionDiagnostic] = result.snapshot.diagnostics;
    expect(expansionDiagnostic).toMatchObject({
      stage: "expand",
      code: "TEMPLATE_NOT_FOUND",
      templateTitle: "Template:Missing",
    });
    // 主位置保留真实失败位置：模板体失败指向模板有效正文，而不是页面调用点。
    if (!expansionDiagnostic?.location) {
      throw new Error("expected the diagnostic to carry a source location");
    }
    expect(expansionDiagnostic.location.sourceId).toMatch(/^effective:/u);
    expect(getSpanText(result.snapshot.graph, expansionDiagnostic.location)).toBe("{{Missing}}");
  });
});
