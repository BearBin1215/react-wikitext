import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import {
  flattenNodes,
  getSpanText,
  mapSourceSpan,
  restoreWikitextSnapshot,
  serializeWikitextSnapshot,
  type WikitextPoint,
  type WikitextSyntaxNode,
} from "react-wikitext/ast";
import { createWikiparser, WikitextParseError } from "react-wikitext/parse";
import { compileWikitext } from "../helpers/expand";

const parser = createWikiparser();
const shapes = ["deep", "wide", "unclosed", "protected"] as const;

// 每个用例独立初始化，筛选或调整测试顺序不会改变生成的源码。
function generate(shape: (typeof shapes)[number], seed: number): string {
  let state = seed;
  function pick<T>(items: readonly T[]): T {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return items[Math.floor((state / 2 ** 32) * items.length)]!;
  }
  const line = () => pick(["\r\n", "\n", "\r"]);
  const atom = () => pick(["😀", "字&copy;", "[[A|x=y]]", "''word''", "{{T||=}}", "<b>x</b>"]);
  const protectedText = () =>
    pick([
      "<nowiki>[[|{{T}}=</nowiki>",
      "<!--|=]]}}-->",
      "<pre>|{{T}}=</pre>",
      "<syntaxhighlight lang='ts'>a||b</syntaxhighlight>",
    ]);
  switch (shape) {
    case "deep": {
      let body = atom();
      for (let i = 0; i < 20; i++) {
        body = pick(["{{T|", "{{U|key=", "{{X||"]) + body + "}}";
      }
      return body;
    }
    case "wide":
      return Array.from({ length: 40 }, () => atom() + pick([" ", "", line()])).join("");
    case "unclosed":
      return (
        Array.from(
          { length: 10 },
          () => pick(["[[", "{{A|", "<ref>", "-{", "{|", "<div>", "<!--"]) + atom() + line(),
        ).join("") + "末尾😀"
      );
    case "protected":
      return Array.from(
        { length: 8 },
        () => "{{T|" + protectedText() + "|key=" + atom() + protectedText() + "}}" + line(),
      ).join("");
  }
}

// 只在回归时删减连续片段，保留同一错误，限制重试次数。结果可直接复制到独立回归用例中。
function shrink(parts: string[], fails: (candidate: string) => boolean): string {
  let attempts = 0;
  for (let width = Math.ceil(parts.length / 2); width > 0; width = Math.floor(width / 2)) {
    for (let i = 0; i < parts.length;) {
      if (++attempts > 64) return parts.join("");
      const candidate = [...parts.slice(0, i), ...parts.slice(i + width)];
      if (fails(candidate.join(""))) parts = candidate;
      else i += width;
    }
  }
  return parts.join("");
}

function checkInput(input: string, shape: (typeof shapes)[number]) {
  const snapshot = parser.parse(input, { retainSyntax: true });
  const { source, syntax } = snapshot;
  assert(syntax, "missing syntax");
  assert(source === input.replace(/\r\n?/gu, "\n"), "incorrect LF source");
  assert(syntax.range[0] === 0 && syntax.range[1] === source.length, "incorrect root bounds");
  if (shape === "protected") {
    const calls = syntax.children.filter((node) => node.type === "template");
    assert(calls.length === source.split("\n").length - 1, "lost protected call");
    assert(
      calls.every((node) => node.children.length === 3),
      "split protected parameter",
    );
  }

  // 不复用解析器的行索引，独立核对 UTF-16 列号。范围包含、非重叠和编号唯一性由恢复器校验。
  function checkPoint(point: WikitextPoint, offset: number) {
    const lines = source.slice(0, offset).split("\n");
    assert(
      point.offset === offset &&
        point.line === lines.length &&
        point.column === lines.at(-1)!.length + 1,
      "incorrect syntax position",
    );
  }
  const ids = new Set<string>();
  const pending: WikitextSyntaxNode[] = [syntax];
  while (pending.length) {
    const node = pending.pop()!;
    ids.add(node.id);
    checkPoint(node.position.start, node.range[0]);
    checkPoint(node.position.end, node.range[1]);
    if (node.type === "text") {
      assert(node.props.data === source.slice(...node.range), "incorrect text range");
    }
    pending.push(...node.children);
  }
  const nodes = flattenNodes(snapshot.ast);
  for (const { origin } of nodes) {
    if (origin?.syntaxId !== undefined)
      assert(ids.has(origin.syntaxId), "missing syntax reference");
  }
  const wire = JSON.parse(JSON.stringify(serializeWikitextSnapshot(snapshot)));
  expect(restoreWikitextSnapshot(wire), "snapshot round trip").toEqual(snapshot);

  const exact = { maxSyntaxNodes: ids.size, maxSemanticNodes: nodes.length };
  const parsed = parser.parse(input, exact);
  assert.deepEqual(parsed.ast, snapshot.ast, "semantic change at exact budget");
  for (const key of ["maxSyntaxNodes", "maxSemanticNodes"] as const) {
    if (exact[key] > 1) {
      assert.throws(
        () => parser.parse(input, { ...exact, [key]: exact[key] - 1 }),
        (error) => error instanceof WikitextParseError && error.code === "SOURCE_TOO_COMPLEX",
        "failed to enforce " + key,
      );
    }
  }
}

describe("generated parser inputs", () => {
  const cases = shapes.flatMap((shape) => [17, 3571, 90901].map((seed) => ({ shape, seed })));
  it.each(cases)("$shape seed=$seed", ({ shape, seed }) => {
    expect.hasAssertions();
    const source = generate(shape, seed);
    try {
      checkInput(source, shape);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      // 保护区用例要求每行有一次两参数调用，缩减时只删除整行。其余用例按码点删除。
      const parts =
        shape === "protected" ? source.match(/[^\r\n]+(?:\r\n?|\n)/gu)! : Array.from(source);
      const reduced = shrink(parts, (candidate) => {
        try {
          checkInput(candidate, shape);
          return false;
        } catch (other) {
          return (
            other instanceof Error && other.name === error.name && other.message === error.message
          );
        }
      });
      throw new Error(
        `Replay with -t '${shape} seed=${seed}'. Reduced source: ${JSON.stringify(reduced)}`,
        { cause: error },
      );
    }
  });

  it("shrinks a failing input without splitting surrogate pairs", () => {
    expect(shrink(Array.from("abc😀xyz"), (input) => input.includes("😀"))).toBe("😀");
  });

  it.each([
    ["heading", "== ", " =="],
    ["link", "[[A|", "]]"],
    ["table", "{|\n| ", " || end\n|}"],
  ])("builds a %s across two template boundaries", async (type, left, right) => {
    const body = "正文😀";
    const { snapshot, status } = await compileWikitext("{{Left}}" + body + "{{Right}}", {
      templates: { "Template:Left": left, "Template:Right": right },
      retainSyntax: true,
    });
    expect(status).toBe("complete");
    expect(snapshot.source).toBe(left + body + right);
    expect(snapshot.syntax).toEqual(parser.compile(snapshot.source).syntax);
    const container = flattenNodes(snapshot.ast).find((node) => node.type === type);
    expect(container?.origin).toMatchObject({ start: 0, end: snapshot.source.length });
    let start = 0;
    for (const [piece, original, precision] of [
      [left, "{{Left}}", "enclosing-invocation"],
      [body, body, "exact"],
      [right, "{{Right}}", "enclosing-invocation"],
    ] as const) {
      const end = start + piece.length;
      const mapped = mapSourceSpan(snapshot.graph, {
        sourceId: snapshot.activeSourceId,
        start,
        end,
      });
      expect(mapped.coverage).toBe("complete");
      expect(mapped.matches).toMatchObject([{ precision }]);
      expect(getSpanText(snapshot.graph, mapped.matches[0]!.to)).toBe(original);
      start = end;
    }
  });
});
