/**
 * CJS 类型入口：验证 `require` 条件会解析到 `.d.cts`，
 * 且 `/view`、`/configs` 等子路径在 CJS 下同样有类型。
 */
import { createElement } from "react";
import type { WikitextNodeBase } from "react-wikitext/ast";
import type { WikitextNodeMap as RegisteredNodeMap } from "react-wikitext/ast-types";
import { MEDIAWIKI_CONFIG, type ParserConfig } from "react-wikitext/configs";
import {
  createTemplateTableProvider,
  createWikitextCompiler,
  type WikitextTemplateTable,
} from "react-wikitext/expand";
import { prepareWikitext, type WikitextRenderSnapshot } from "react-wikitext/hast";
import { createWikiparser, parseWikitext, type WikitextParsedSnapshot } from "react-wikitext/parse";
import { flattenNodes, isNodeType } from "react-wikitext/query";
import {
  AstTree,
  NodeInspector,
  type AstTreeProps,
  type NodeInspectorProps,
} from "react-wikitext/devtools";
import { type useWikitextContext, WikitextView, type WikitextViewProps } from "react-wikitext/view";

declare const viewContext: ReturnType<typeof useWikitextContext>;
const contextSnapshot: WikitextRenderSnapshot = viewContext.snapshot;
void contextSnapshot;
void viewContext.sourceAttributes;
void viewContext.components;
// @ts-expect-error 渲染器桥接表不属于公共 Context。
void viewContext.bridgeComponents;

declare module "react-wikitext/ast-types" {
  interface WikitextNodeMap {
    cjsCallout: WikitextNodeBase<"cjsCallout"> & { readonly title: string };
  }
}

declare module "hast" {
  interface RootData {
    cjsLabel?: string;
  }
}

const config: ParserConfig = MEDIAWIKI_CONFIG;
const document: WikitextParsedSnapshot = parseWikitext("== A ==", { pageName: "Page" });
const esmCallout: RegisteredNodeMap["consumerCallout"] = {
  type: "consumerCallout",
  id: "esm-callout",
  tone: "info",
};
void esmCallout;
for (const node of flattenNodes(document.ast)) {
  if (isNodeType(node, "cjsCallout")) {
    const title: string = node.title;
    void title;
  }
  if (isNodeType(node, "consumerCallout")) {
    const tone: "info" | "warn" = node.tone;
    void tone;
  }
}
const prepared: WikitextRenderSnapshot = prepareWikitext(document);
const rootLabel: string | undefined = prepared.hast.data?.cjsLabel;
void rootLabel;
const props: WikitextViewProps = { snapshot: prepared, idPrefix: "" };
const astTreeProps: AstTreeProps = {
  document,
  kind: "semantic",
  selectedId: null,
  getNodeLabel: (_node, fallback) => fallback,
};
const inspectorProps: NodeInspectorProps = {
  document: prepared,
  node: prepared.ast,
  style: { height: 480 },
};

const templateTable: WikitextTemplateTable = new Map([
  ["Template:A", "a"],
  ["Template:B", "b"],
]);
const compiler = createWikitextCompiler({
  parser: createWikiparser(),
  provider: createTemplateTableProvider({
    key: "consumer",
    revision: "v1",
    templates: templateTable,
  }),
});
const input = { key: "page", revision: "1", text: "{{A}}{{B}}" };

export const element = createElement(WikitextView, props);
export const astTreeElement = createElement(AstTree, astTreeProps);
export const inspectorElement = createElement(NodeInspector, inspectorProps);
export const parserName = config.parserFunction.length;
export const expanded = compiler.compile(input);
export const expandedPure = compiler.compile({ ...input, text: "{{#if:1|a|b}}" });
