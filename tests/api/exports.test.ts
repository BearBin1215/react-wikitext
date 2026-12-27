import { describe, expect, it } from "vitest";
import * as rootEntry from "react-wikitext";
import * as ast from "react-wikitext/ast";
import * as configs from "react-wikitext/configs";
import * as devtools from "react-wikitext/devtools";
import * as expand from "react-wikitext/expand";
import * as hast from "react-wikitext/hast";
import * as parse from "react-wikitext/parse";
import * as preview from "react-wikitext/preview";
import * as query from "react-wikitext/query";
import * as unified from "react-wikitext/unified";
import * as view from "react-wikitext/view";
import * as worker from "react-wikitext/worker";
import { entries } from "../../build/entries";
import pkg from "../../package.json";

const QUERY_EXPORTS = [
  "findNodeAtOffset",
  "findNodeById",
  "findRenderedNodes",
  "findSource",
  "findSourceByRole",
  "flattenNodes",
  "getFileParameters",
  "getSourcePosition",
  "getSourceText",
  "getSpanText",
  "getTemplateParameters",
  "isNodeType",
  "locateRenderedNode",
  "mapSourceSpan",
  "toPlainText",
] as const;

/**
 * 公共导出面：新增或删除这些符号时，同步更新文档站的 API 参考页。
 * 这里只固定主要运行时导出，类型导出由 consumer 类型测试覆盖。
 */
const SURFACE = {
  root: ["Wikitext", "WikitextView", "WikitextFragment", "useWikitextIds", "WikitextError"],
  ast: [
    "AST_SCHEMA_VERSION",
    "COMPILATION_SCHEMA_VERSION",
    "RENDER_SCHEMA_VERSION",
    "SOURCE_GRAPH_VERSION",
    "SYNTAX_SCHEMA_VERSION",
    "WikitextError",
    "WikitextParseError",
    "createWikitextParser",
    ...QUERY_EXPORTS,
    "hashText",
    "validateSourceGraph",
  ],
  parse: [
    "DEFAULT_MAX_SOURCE_LENGTH",
    "WikitextError",
    "WikitextParseError",
    "createWikiparser",
    "createWikitextParser",
    "parseWikitext",
  ],
  expand: [
    "WikitextError",
    "WikitextExpandError",
    "createWikitextCompiler",
    "createTemplateTableProvider",
  ],
  hast: [
    "DEFAULT_PREPARE_POLICY",
    "DEFAULT_WIKITEXT_LABELS",
    "WikitextError",
    "WikitextPrepareError",
    "prepareWikitext",
    "prepareWikitextAsync",
    "restoreWikitextRenderSnapshot",
    "sanitizeHref",
    "sanitizeImageUrl",
    "sanitizedAttributesToProps",
    "serializeWikitextRenderSnapshot",
  ],
  unified: ["createWikitextProcessor", "getWikitextSnapshot", "getWikitextRenderSnapshot"],
  view: [
    "WikitextFragment",
    "WikitextView",
    "useWikitextContext",
    "useWikitextIds",
    "useWikitextLabels",
  ],
  preview: ["useWikitextPreview", "createWikitextWorkerExecutor"],
  worker: ["attachWikitextWorker", "createWikitextWorkerHandler"],
  configs: ["MEDIAWIKI_CONFIG", "createMediaWikiConfig"],
  devtools: [
    "AstTree",
    "NodeInspector",
    "DEFAULT_AST_TREE_LABELS",
    "DEFAULT_NODE_INSPECTOR_LABELS",
    "findAstTreeNode",
    "getNodeRange",
    "getNodeSource",
    "isSyntaxNode",
    "remapExpandedIds",
    "restoreSelectedId",
    "snapshotSelection",
  ],
} as const;

describe("public export surface", () => {
  it("publishes exactly the configured package entries and package.json", () => {
    const paths = entries.map(({ id }) => id.replace(pkg.name, "."));
    expect(new Set(Object.keys(pkg.exports))).toEqual(new Set([...paths, "./package.json"]));
  });

  it.each([
    ["root", rootEntry],
    ["ast", ast],
    ["parse", parse],
    ["expand", expand],
    ["hast", hast],
    ["unified", unified],
    ["view", view],
    ["preview", preview],
    ["worker", worker],
    ["configs", configs],
    ["devtools", devtools],
  ] as const)("%s keeps its runtime exports", (name, module) => {
    const exported = new Set(Object.keys(module));
    for (const symbol of SURFACE[name]) {
      expect(exported.has(symbol), `${name}: ${symbol}`).toBe(true);
    }
  });

  it("exposes only the shared AST query functions from /query", () => {
    expect(new Set(Object.keys(query))).toEqual(new Set(QUERY_EXPORTS));
    expect(ast).toMatchObject({ ...query });
  });

  it("keeps orchestration and devtools exports in their dedicated entries", () => {
    for (const symbol of [
      "prepareWikitext",
      "parseWikitext",
      "createWikitextCompiler",
      "createTemplateTableProvider",
      "AstTree",
      "NodeInspector",
    ]) {
      expect(symbol in rootEntry, symbol).toBe(false);
    }
  });

  it("keeps source graph construction out of public entries", () => {
    const modules = [
      rootEntry,
      ast,
      query,
      parse,
      expand,
      hast,
      unified,
      view,
      preview,
      worker,
      configs,
      devtools,
    ];
    for (const symbol of [
      "bindSegmentSources",
      "createSourceGraphBuilder",
      "effectiveSourceId",
      "expandedSourceId",
      "inputSourceId",
      "normalizeWithSegments",
      "normalizedSourceId",
      "templateSourceId",
    ]) {
      for (const module of modules) {
        expect(symbol in module, symbol).toBe(false);
      }
    }
  });
});
