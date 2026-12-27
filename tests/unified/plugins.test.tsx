import type { VFile } from "vfile";
import { describe, expect, it } from "vitest";
import type { Root, RootContent } from "hast";
import {
  findNodeById,
  flattenNodes,
  type WikitextParsedSnapshot,
  type WikitextNode,
  type WikitextRoot,
} from "react-wikitext/ast";
import { prepareWikitext, prepareWikitextAsync, WikitextPrepareError } from "react-wikitext/hast";
import { createWikiparser } from "react-wikitext/parse";
import {
  createWikitextProcessor,
  getWikitextSnapshot,
  getWikitextRenderSnapshot,
} from "react-wikitext/unified";

const parser = createWikiparser();

class PluginResource {
  readonly active = true;
}

function removeFirstChild(tree: WikitextRoot): void {
  const size = flattenNodes(tree).length;
  const first = tree.children[0]!;
  expect(findNodeById(tree, first.id)).toBe(first);
  (tree.children as WikitextNode[]).shift();
  expect(flattenNodes(tree).length).toBeLessThan(size);
  expect(findNodeById(tree, first.id)).toBeUndefined();
}

function firstText(root: WikitextRoot): string | undefined {
  for (const node of flattenNodes(root)) {
    if (node.type === "text") {
      return node.value;
    }
  }
  return undefined;
}

function collectHastNodeIds(root: Root): string[] {
  const ids: string[] = [];
  const visit = (node: Root | RootContent): void => {
    if (node.type === "root") {
      for (const child of node.children) {
        visit(child);
      }
      return;
    }
    if (node.type !== "element") {
      return;
    }
    const id = (node.data as { wikitext?: { id?: string } } | undefined)?.wikitext?.id;
    if (id !== undefined) {
      ids.push(id);
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return ids;
}

describe("wikitext processor", () => {
  it("isolates a repeated registration from a concurrent run waiting for the wiki stage", async () => {
    const observed: string[] = [];
    const first = { nested: { value: "initial" } };
    const report = (options: typeof first) => () => {
      observed.push(options.nested.value);
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const processor = createWikitextProcessor({ parser })
      .useWikitext(() => async (tree) => {
        if (firstText(tree) === "wait") await gate;
      })
      .useHast([report, first]);
    const waiting = processor.run("wait");
    processor.useHast([report, { nested: { value: "updated" } }]);
    await processor.run("next");
    release();
    await waiting;
    expect(observed).toEqual(["updated", "initial"]);
    expect(first.nested.value).toBe("initial");
  });

  it("merges frozen options across presets once per stage without copying plugin resources", () => {
    const resource = new PluginResource();
    const callback = () => resource.active;
    const first = Object.freeze({ nested: Object.freeze({ a: 1, b: 2 }), callback, resource });
    const calls: (typeof first)[] = [];
    const plugin = (options: typeof first) => () => {
      calls.push(options);
    };
    prepareWikitext(parser.parse("text"), {
      wikitextPlugins: [[plugin, first], plugin, { plugins: [[plugin, { nested: { a: 3 } }]] }],
      rehypePlugins: [
        [plugin, first],
        [plugin, { nested: { b: 4 } }],
      ],
    });
    expect(calls.map((options) => options.nested)).toEqual([
      { a: 3, b: 2 },
      { a: 1, b: 4 },
    ]);
    expect(
      calls.every((options) => options.callback === callback && options.resource === resource),
    ).toBe(true);
    expect(first.nested).toEqual({ a: 1, b: 2 });
  });

  it("preserves undefined, array slots and untouched resources across repeated registrations", async () => {
    const resource = { connection: true };
    const initial = Object.freeze({
      optional: undefined,
      list: Object.freeze([Object.freeze({ a: 1 }), undefined]),
      nested: Object.freeze({ key: 1 }),
      resource,
    });
    const calls: unknown[][] = [];
    const report =
      (...options: unknown[]) =>
      () => {
        calls.push(options);
      };
    const plugins = [
      { plugins: [{ plugins: [[report, initial, "first"]] }] },
      [report],
      [report, { list: [{ b: 2 }] }],
      { plugins: [[report, { nested: { next: 2 } }, "last"]] },
      report,
    ];
    await prepareWikitextAsync(parser.parse("text"), {
      wikitextPlugins: plugins,
      rehypePlugins: plugins,
    });
    const merged = {
      optional: undefined,
      list: [{ a: 1, b: 2 }, undefined],
      nested: { key: 1, next: 2 },
      resource,
    };
    expect(calls).toStrictEqual([
      [merged, "last"],
      [merged, "last"],
    ]);
    expect((calls[0]![0] as typeof initial).resource).toBe(resource);
    expect(calls[0]![0]).not.toBe(calls[1]![0]);
    expect(initial.list).toStrictEqual([{ a: 1 }, undefined]);
    expect(initial.nested).toEqual({ key: 1 });
  });

  it("replaces class instances and starts a fresh merge after non-object registrations", () => {
    const resource = new PluginResource();
    const previous = {
      get unused() {
        throw new Error("replaced options must not be read");
      },
    };
    const calls: unknown[] = [];
    const report = (options: unknown) => () => {
      calls.push(options);
    };
    const next = Object.freeze({ next: true });
    prepareWikitext(parser.parse("text"), {
      wikitextPlugins: [
        [report, previous],
        [report, resource],
      ],
      rehypePlugins: [
        [report, previous],
        [report, false],
        [report, next],
        [report, { added: true }],
      ],
    });
    expect(calls[0]).toBe(resource);
    expect(calls[1]).toEqual({ next: true, added: true });
  });

  it("runs semantic and HAST plugins, then sanitizes the result", () => {
    const processor = createWikitextProcessor({ parser });
    processor.useHast(() => (tree: Root) => {
      // 模拟真实高亮插件生成的结构，并顺带注入不安全的属性。
      for (const child of tree.children) {
        if (child.type === "element" && child.tagName === "p") {
          child.children = [
            {
              type: "element",
              tagName: "span",
              properties: { className: ["hljs-string"], onClick: "alert(1)" },
              children: [{ type: "text", value: "highlighted" }],
            },
          ];
        }
      }
    });

    const prepared = processor.runSync("== H ==\ntext");
    expect(prepared.headings[0]?.id).toBe("H");

    const paragraph = prepared.hast.children.find(
      (node) => node.type === "element" && node.tagName === "p",
    );
    expect(paragraph?.type).toBe("element");
    if (paragraph?.type !== "element") {
      return;
    }
    const span = paragraph.children[0];
    expect(span?.type).toBe("element");
    if (span?.type !== "element") {
      return;
    }
    expect(span.properties.className).toEqual(["hljs-string"]);
    expect(span.properties.onClick).toBeUndefined();
  });

  it("creates a source link with resolver data from options", () => {
    const prepared = createWikitextProcessor({
      parser,
      resolveLink: () => ({ href: "/wiki/A" }),
    }).runSync("[[A|B]]");
    expect(JSON.stringify(prepared.hast)).toContain("/wiki/A");
    expect(prepared.ast.type).toBe("root");
  });

  it("requires an explicit parser", () => {
    expect(() => createWikitextProcessor({} as never)).toThrow(WikitextPrepareError);
  });

  it("adopts a replaced working tree and keeps the parsed snapshot intact", () => {
    let original: WikitextParsedSnapshot | undefined;
    const processor = createWikitextProcessor({ parser });
    processor.useWikitext(() => (tree: WikitextRoot, file: VFile) => {
      original = getWikitextSnapshot(file);
      const next = structuredClone(tree);
      for (const node of flattenNodes(next)) {
        if (node.type === "text") {
          (node as { value: string }).value = "after";
        }
      }
      return next;
    });
    const prepared = processor.runSync("before");
    expect(firstText(prepared.ast)).toBe("after");
    expect(original).toBeDefined();
    expect(firstText(original!.ast)).toBe("before");
  });

  it.each(["sync", "async"])(
    "reads current nodes before and after a %s tree replacement",
    async (mode) => {
      const source = parser.parse("one\n\ntwo");
      const parsedNodes = flattenNodes(source.ast);
      const replace = (tree: WikitextRoot) => {
        expect(tree).not.toBe(source.ast);
        removeFirstChild(tree);
        const copy = structuredClone(tree);
        expect(firstText(copy)).toBe("two");
        const first = copy.children[0]!;
        expect(findNodeById(copy, first.id)).toBe(first);
        return copy;
      };
      const plugins = [
        () => (mode === "sync" ? replace : async (tree: WikitextRoot) => replace(tree)),
        () => removeFirstChild,
        () => (tree: WikitextRoot) => {
          expect(flattenNodes(tree)).toEqual([tree]);
          expect(findNodeById(tree, source.ast.children[1]!.id)).toBeUndefined();
        },
      ];
      const options = { wikitextPlugins: plugins };
      const prepared =
        mode === "sync"
          ? prepareWikitext(source, options)
          : await prepareWikitextAsync(source, options);
      expect(flattenNodes(prepared.ast)).toEqual([prepared.ast]);
      expect(flattenNodes(prepared.ast)).toBe(flattenNodes(prepared.ast));
      expect(flattenNodes(source.ast)).toBe(parsedNodes);
      expect(source.ast.children).toHaveLength(2);
    },
  );

  it("isolates the parsed snapshot from in-place plugin edits", () => {
    let metaBefore: string | undefined;
    let diagnosticsBefore: unknown;
    let original: WikitextParsedSnapshot | undefined;
    const processor = createWikitextProcessor({ parser });
    processor.useWikitext(() => (tree: WikitextRoot, file: VFile) => {
      original = getWikitextSnapshot(file);
      metaBefore = JSON.stringify(original!.meta);
      diagnosticsBefore = structuredClone(original!.diagnostics);
      for (const node of flattenNodes(tree)) {
        if (node.type === "text") {
          (node as { value: string }).value = "after";
        }
      }
    });
    const prepared = processor.runSync("before");
    expect(firstText(prepared.ast)).toBe("after");
    expect(firstText(original!.ast)).toBe("before");
    expect(JSON.stringify(original!.meta)).toBe(metaBefore);
    expect(original!.diagnostics).toEqual(diagnosticsBefore);
  });

  it("validates the plugin tree and reassigns ids before conversion", () => {
    const processor = createWikitextProcessor({ parser });
    processor.useWikitext(() => (tree: WikitextRoot) => {
      const first = tree.children[0];
      if (first) {
        (tree as unknown as { children: WikitextNode[] }).children.unshift(structuredClone(first));
      }
    });
    const prepared = processor.runSync("== First ==\n\n== Second ==");
    const ids = flattenNodes(prepared.ast).map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(prepared.headings.map((heading) => heading.id)).toEqual(["First", "First_2", "Second"]);
    for (const [index, heading] of prepared.headings.entries()) {
      expect(findNodeById(prepared.ast, heading.nodeId)).toBe(prepared.ast.children[index]);
    }
    const [copy, first] = prepared.ast.children;
    expect(copy!.origin?.syntaxId).toBeDefined();
    expect(copy!.origin?.syntaxId).toBe(first!.origin?.syntaxId);
    for (const node of flattenNodes(prepared.ast)) {
      expect(findNodeById(prepared.ast, node.id)).toBe(node);
    }
    for (const id of collectHastNodeIds(prepared.hast)) {
      expect(findNodeById(prepared.ast, id)).toBeDefined();
    }
  });

  it.each(["shared", "cyclic"])("rejects %s node references in the wiki stage", async (kind) => {
    const processor = createWikitextProcessor({ parser });
    processor.useWikitext(() => (tree: WikitextRoot) => {
      const children = tree.children as WikitextNode[];
      children.push(kind === "cyclic" ? tree : children[0]!);
      expect(flattenNodes(tree)).toHaveLength(3);
    });
    const error = { code: "PREPARE_FAILED", stage: "wikitext" };
    expect(() => processor.runSync("text")).toThrow(expect.objectContaining(error));
    await expect(processor.run("text")).rejects.toMatchObject(error);
  });

  it("rejects invalid or over-budget working trees before conversion", () => {
    const nonRoot = createWikitextProcessor({ parser });
    nonRoot.useWikitext(
      () => () => ({ type: "paragraph", id: "0", children: [] }) as unknown as WikitextRoot,
    );
    expect(() => nonRoot.runSync("x")).toThrow(WikitextPrepareError);

    const badChildren = createWikitextProcessor({ parser });
    badChildren.useWikitext(
      () => () => ({ type: "root", id: "0", children: [42] }) as unknown as WikitextRoot,
    );
    expect(() => badChildren.runSync("x")).toThrow(WikitextPrepareError);

    let deepNode = { type: "text", id: "deep", value: "x" } as WikitextNode;
    for (let index = 0; index < 1_100; index++) {
      deepNode = {
        type: "paragraph",
        id: `p-${index}`,
        children: [deepNode],
      } as unknown as WikitextNode;
    }
    const tooDeep = createWikitextProcessor({ parser });
    tooDeep.useWikitext(
      () => () => ({ type: "root", id: "0", children: [deepNode] }) as unknown as WikitextRoot,
    );
    try {
      tooDeep.runSync("x");
      throw new Error("expected the over-budget tree to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(WikitextPrepareError);
      expect((error as WikitextPrepareError).stage).toBe("wikitext");
    }
  });

  it("tags wiki and rehype messages with their own stages", () => {
    const processor = createWikitextProcessor({ parser });
    processor.useWikitext(() => (tree: WikitextRoot, file: VFile) => {
      void tree;
      file.message("wiki warning", { ruleId: "WIKI_RULE" });
    });
    processor.useHast(() => (tree: Root, file: VFile) => {
      void tree;
      file.message("rehype warning", { ruleId: "REHYPE_RULE" });
    });
    const prepared = processor.runSync("text");
    const wiki = prepared.diagnostics.filter((diagnostic) => diagnostic.code === "WIKI_RULE");
    const rehype = prepared.diagnostics.filter((diagnostic) => diagnostic.code === "REHYPE_RULE");
    expect(wiki).toHaveLength(1);
    expect(wiki[0]?.stage).toBe("wikitext");
    expect(rehype).toHaveLength(1);
    expect(rehype[0]?.stage).toBe("rehype");
  });

  it("starts each run with fresh state", () => {
    const processor = createWikitextProcessor({ parser });
    processor.useWikitext(() => (tree: WikitextRoot, file: VFile) => {
      void tree;
      file.message("once", { ruleId: "EACH_RUN" });
    });
    processor.runSync("first");
    const second = processor.runSync("second");
    expect(second.source).toBe("second");
    expect(firstText(second.ast)).toBe("second");
    expect(second.diagnostics.filter((diagnostic) => diagnostic.code === "EACH_RUN")).toHaveLength(
      1,
    );
    expect(second.meta.parser).toBe(parser.name);
  });

  it("exposes the rendered snapshot through typed VFile readers", () => {
    let parsed: WikitextParsedSnapshot | undefined;
    let rendered: ReturnType<typeof getWikitextRenderSnapshot>;
    const processor = createWikitextProcessor({ parser });
    processor.useHast(() => (tree: Root, file: VFile) => {
      void tree;
      parsed = getWikitextSnapshot(file);
      rendered = getWikitextRenderSnapshot(file);
    });
    processor.runSync("text");
    expect(parsed?.ast.type).toBe("root");
    // 快照在最终阶段才写入，HAST 插件阶段还读不到。
    expect(rendered).toBeUndefined();
  });

  it("uses the plugin list from the start of each run", async () => {
    const processor = createWikitextProcessor({ parser });
    processor.useWikitext(() => async () => {
      await Promise.resolve();
    });
    const pending = processor.run("first");
    processor.useHast(() => (_tree, file: VFile) => {
      file.message("added later");
    });
    expect((await pending).diagnostics).toEqual([]);
    expect((await processor.run("second")).diagnostics).toMatchObject([
      { stage: "rehype", message: "added later" },
    ]);
  });

  it("keeps unified's option merging within a single stage", () => {
    const processor = createWikitextProcessor({ parser });
    const calls: unknown[] = [];
    function report(options: unknown) {
      return () => {
        calls.push(options);
      };
    }
    processor.useHast([report, { label: "first" }], [report, { value: "second" }]);
    processor.runSync("text");
    expect(calls).toEqual([{ label: "first", value: "second" }]);
  });

  it("does not publish a snapshot if the final profiling callback fails", async () => {
    const files: VFile[] = [];
    const processor = createWikitextProcessor({
      parser,
      profile(stage) {
        if (stage === "prepare-assemble") {
          throw new Error("profile failed");
        }
      },
    });
    processor.useHast(() => (_tree, file: VFile) => {
      files.push(file);
    });
    expect(() => processor.runSync("text")).toThrow("profile failed");
    await expect(processor.run("text")).rejects.toThrow("profile failed");
    expect(files).toHaveLength(2);
    expect(files[0]).not.toBe(files[1]);
    expect(files.map(getWikitextRenderSnapshot)).toEqual([undefined, undefined]);
  });

  it("supports async plugins and rejects them on the sync path", async () => {
    const processor = createWikitextProcessor({ parser });
    processor.useHast(() => async (tree: Root) => {
      await Promise.resolve();
      tree.children.push({
        type: "element",
        tagName: "span",
        properties: {},
        children: [{ type: "text", value: "async" }],
      });
    });
    expect(() => processor.runSync("text")).toThrow(/runSync/u);
    const prepared = await processor.run("text");
    expect(JSON.stringify(prepared.hast)).toContain("async");
  });

  it("allows custom semantic nodes through handlers", () => {
    const processor = createWikitextProcessor({
      parser,
      handlers: {
        callout: () => ({
          type: "element",
          tagName: "span",
          properties: {},
          children: [{ type: "text", value: "handled" }],
        }),
      },
    });
    processor.useWikitext(() => (tree: WikitextRoot) => {
      (tree as unknown as { children: WikitextNode[] }).children.push({
        type: "callout",
        id: "callout",
        children: [{ type: "text", id: "callout-text", value: "note" }],
      } as unknown as WikitextNode);
    });
    const prepared = processor.runSync("x");
    expect(JSON.stringify(prepared.hast)).toContain("handled");
  });

  it("accepts empty plugin lists", () => {
    const processor = createWikitextProcessor({
      parser,
      wikitextPlugins: [],
      rehypePlugins: [],
    });
    expect(() => processor.runSync("x")).not.toThrow();
  });
});
