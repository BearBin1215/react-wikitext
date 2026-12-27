import { describe, expect, it } from "vitest";
import { createWikiparser } from "react-wikitext/parse";
import { compileWikitext, templateProvider } from "../helpers/expand";

async function expand(text: string, templates: Record<string, string> = {}) {
  const requests: string[] = [];
  const result = await compileWikitext(text, {
    retainSyntax: true,
    provider: templateProvider((title) => {
      requests.push(title);
      const source = templates[title];
      return source === undefined ? null : { title, source };
    }),
  });
  return { ...result, requests };
}

describe("dynamic template names", () => {
  it("normalizes the evaluated namespace, title and fragment before requesting the target", async () => {
    const { requests, snapshot } = await expand(
      "{{ {{#if:1|help|{{Unused}}}}:{{Word}} post #section|{{Unused}}}}",
      { "Template:Word": "title", "Help:Title_post": "ok" },
    );
    expect(requests).toEqual(["Template:Word", "Help:Title_post"]);
    expect(snapshot.source).toBe("ok");
    expect(snapshot.graph.invocations[0]).toMatchObject({
      name: "Help:Title_post",
      templateTitle: "Help:Title_post",
      status: "expanded",
    });
  });

  it("expands nested dependencies of an unregistered call inside a link fragment", async () => {
    const { requests, snapshot } = await expand("[[Page#{{#unknown:{{T}}}}]]", {
      "Template:T": "[[x]]",
    });
    expect(requests).toEqual(["Template:T"]);
    expect(snapshot.source).toBe("[[Page#{{#unknown:[[x]]}}]]");
    expect(snapshot.ast.children[0]).toMatchObject({
      children: [{ page: "Page", fragment: "{{#unknown:[[x]]}}" }],
    });
  });

  it("retains an unresolved name and its original syntax without reading the arguments", async () => {
    const source = "{{A {{Missing}} B|{{Unused}}}}";
    const { status, requests, snapshot } = await expand(source);
    expect(status).toBe("partial");
    expect(requests).toEqual(["Template:Missing"]);
    expect(snapshot.source).toBe(source);
    const template = snapshot.syntax!.children[0]!;
    expect(template.props.dynamic).toBe(true);
    expect(template.props.name).toBeUndefined();
    const name = template.children[0]!;
    expect(name.type).toBe("template-name");
    expect(source.slice(...name.range)).toBe("A {{Missing}} B");
    expect(snapshot.graph.invocations).toMatchObject([
      {
        name: "",
        status: "preserved",
        reason: "UNRESOLVED_DEPENDENCY",
        start: 0,
        end: source.length,
      },
      { name: "Template:Missing", status: "preserved", reason: "TEMPLATE_NOT_FOUND" },
    ]);
  });

  it.each(["{{!}}", "%20", "&#91;", "/../"])(
    "rejects a title containing the evaluated fragment %s without requesting it",
    async (fragment) => {
      const source = "{{A{{#if:1|" + fragment + "|{{Unused}}}}B|{{Unused}}}}";
      const { requests, snapshot } = await expand(source);
      expect(requests).toEqual([]);
      expect(snapshot.source).toBe(source);
      expect(snapshot.diagnostics).toMatchObject([{ code: "TEMPLATE_NOT_FOUND" }]);
    },
  );
});

describe("dynamic parameter keys", () => {
  it.each([
    ["{{K|[[{{Name}}]]=value}}", "{{{[[k]]|no}}}"],
    ["{{K|[[k]]=value}}", "{{{[[{{Name}}]]|no}}}"],
  ])("expands calls nested inside a link on either side of a binding in %s", async (text, body) => {
    const { requests, snapshot } = await expand(text, { "Template:K": body, "Template:Name": "k" });
    expect(requests).toEqual(["Template:K", "Template:Name"]);
    expect(snapshot.source).toBe("value");
  });

  it("evaluates the last matching key before fetching an earlier value or default", async () => {
    const { requests, snapshot } = await expand(
      "{{T|k={{Unused}}|{{#if:1|{{lc:K}}|{{Unused}}}}=value}}",
      { "Template:T": "{{{k|{{Unused}}}}}" },
    );
    expect(requests).toEqual(["Template:T"]);
    expect(snapshot.source).toBe("value");
  });

  it.each(["\u3000", "\u00a0", "\f"])("keeps %j in static and evaluated keys", async (space) => {
    const key = space + "k" + space;
    const dynamic = space + "{{lc:K}}" + space;
    const templates = { "Template:T": "{{{k|no}}}/{{{" + key + "|no}}}/{{{" + dynamic + "|no}}}" };
    const results = await Promise.all(
      [key, dynamic].map((field) => expand("{{T| " + field + " =x}}", templates)),
    );
    expect(results.map(({ snapshot }) => snapshot.source)).toEqual(["no/x/x", "no/x/x"]);
    const parsed = createWikiparser().parse("{{T| " + key + " ={{{ " + key + " }}}}}");
    expect(parsed.ast.children[0]).toMatchObject({
      children: [{ name: key, children: [{ type: "argument", name: key }] }],
    });
  });

  it.each([
    ["<gallery>File:X.png|{{Unused}}</gallery>", "no"],
    ["<nowiki>{{Unused}}</nowiki>", "no"],
    ["<nowiki><!--a--></nowiki>", "no"],
    ["<pre>abc</pre>", "no"],
    ["<!--{{Unused}}-->", "value"],
  ])(
    "skips calls inside %s while resolving neighboring key fragments",
    async (protectedText, expected) => {
      const body = "{{{k" + protectedText + "|no}}}";
      const { requests, snapshot } = await expand("{{K|{{Name}}" + protectedText + "=value}}", {
        "Template:K": body,
        "Template:Name": "k",
      });
      expect(requests).toEqual(["Template:K", "Template:Name"]);
      expect(snapshot.source).toBe(expected);
    },
  );

  it.each(["<nowiki>a</nowiki>", "<pre>abc</pre>", "<gallery>File:X.png|{{Unused}}</gallery>"])(
    "matches only the same forwarded raw argument in %s",
    async (raw) => {
      const { requests, snapshot } = await expand("{{Outer|" + raw + "}}", {
        "Template:Outer": "{{T|p {{{1}}} q=x|key={{{1}}}}}",
        "Template:T": "{{{p {{{key}}} q|no}}}/{{{p " + raw + " q|no}}}/{{{p{{{key}}} q|no}}}",
      });
      expect(requests).toEqual(["Template:Outer", "Template:T"]);
      expect(snapshot.source).toBe("x/no/no");
      expect(snapshot.graph.invocations.some((call) => call.name === "p " + raw + " q")).toBe(true);
    },
  );

  it("ends an unclosed comment in a key at the end of its template", async () => {
    const { snapshot } = await expand("{{T|k{{Open}}X{{Close}}=x}}", {
      "Template:Open": "<!--",
      "Template:Close": "-->",
      "Template:T": "{{{k|no}}}/{{{kX-->|no}}}",
    });
    expect(snapshot.source).toBe("no/x");
  });

  it("evaluates #tag attribute names without dropping neighboring static attributes", async () => {
    const { requests, snapshot } = await expand("{{#tag:poem|x|cl{{lc:AS}}s=y|id=z}}");
    expect(requests).toEqual([]);
    expect(snapshot.source).toBe('<poem class="y" id="z">x</poem>');
  });

  it.each([
    "{{#tag:poem|x|{{Missing}}={{Unused}}}}",
    "{{#switch:k|{{Missing}}={{Unused}}|#default=no}}",
  ])(
    "preserves a call with an unresolved key without requesting the value in %s",
    async (source) => {
      const { status, requests, snapshot } = await expand(source);
      expect(status).toBe("partial");
      expect(requests).toEqual(["Template:Missing"]);
      expect(snapshot.source).toBe(source);
      expect(snapshot.diagnostics.map(({ code }) => code)).toEqual([
        "TEMPLATE_NOT_FOUND",
        "UNRESOLVED_DEPENDENCY",
      ]);
    },
  );

  it.each([
    ["{{#switch:k|{{lc:K}}=ok|#default={{Unused}}}}", "ok"],
    ["{{#switch:k|k|{{Unused}}=ok|#default=no}}", "ok"],
    ["{{#switch:k|k|{{Unused}}|y=ok|#default=no}}", "ok"],
    ["{{#switch:k|k|{{Unused}}|ok}}", "ok"],
    ["{{#switch:z|{{#if:1|#default|no}}=other|k={{Unused}}}}", "other"],
  ])("resolves #switch keys only until a branch matches in %s", async (source, expected) => {
    const { requests, snapshot } = await expand(source);
    expect(requests).toEqual([]);
    expect(snapshot.source).toBe(expected);
  });
});
