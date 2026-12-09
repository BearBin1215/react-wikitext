import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createWikiparser,
  parseWikitext,
  type WikitextParsedSnapshot,
  type WikitextParseOptions,
  type WikitextParser,
  type WikitextSyntaxNode,
} from "@/parse";
import { PARSE_MAX_STAGE } from "@/parse/loadParser";
import { MEDIAWIKI_CONFIG, type ParserConfig } from "@/configs";
import { normalizeConfig } from "@/configs/config";
import { prepareWikitext, type WikitextPrepareOptions } from "@/hast";
import { WikitextView, type WikitextViewProps } from "@/view";

const require = createRequire(import.meta.url);
interface NodeParserModule {
  default: {
    parse(
      source: string,
      include: boolean,
      maxStage: number,
      config: ParserConfig,
      page?: string,
    ): {
      json(): OracleNode;
      toHtml(): string;
    };
  };
}
const NodeParser = (require("wikiparser-node") as NodeParserModule).default;

interface OracleNode {
  type?: string;
  name?: string;
  data?: string;
  range?: [number, number];
  childNodes?: OracleNode[];
}

interface TestParseOptions extends WikitextParseOptions {
  readonly config?: ParserConfig;
}

export function cloneConfig(config: ParserConfig = MEDIAWIKI_CONFIG): ParserConfig {
  return normalizeConfig(config);
}

function createParser(config: ParserConfig = MEDIAWIKI_CONFIG): WikitextParser {
  return createWikiparser({ config: cloneConfig(config) });
}

export function parse(source: string, options: TestParseOptions = {}): WikitextParsedSnapshot {
  const { config, ...rest } = options;
  const parseOptions: WikitextParseOptions = {
    pageName: "Demo",
    retainSyntax: true,
    ...rest,
  };
  return config
    ? createParser(config).parse(source, parseOptions)
    : parseWikitext(source, parseOptions);
}

export function prepare(source: string, options: WikitextPrepareOptions = {}) {
  return prepareWikitext(parse(source), options);
}

/** 测试默认使用 MediaWiki 裸锚点，避免每次断言都依赖自动实例前缀。 */
const TEST_PREPARE_OPTIONS: WikitextPrepareOptions = { headingIdStrategy: "mediawiki" };

/** 与 MediaWiki 输出对照时使用的准备选项：裸锚点加固定链接解析。 */
export const MEDIAWIKI_COMPARE_OPTIONS: WikitextPrepareOptions = {
  ...TEST_PREPARE_OPTIONS,
  resolveLink: ({ target }) => ({ href: "/wiki/" + encodeURIComponent(target) }),
};

export function renderView(
  source: string,
  props: Omit<WikitextViewProps, "snapshot"> = {},
  prepareOptions: WikitextPrepareOptions = {},
): string {
  return renderToStaticMarkup(
    createElement(WikitextView, {
      snapshot: prepare(source, { ...TEST_PREPARE_OPTIONS, ...prepareOptions }),
      ...props,
    }),
  );
}

/** 提取渲染结果中的段落文本并折叠空白，便于比较段落边界与 `<br>` 位置。 */
export function renderedParagraphs(source: string): string[] {
  return [...renderView(source).matchAll(/<p class="wikitext-paragraph">([\s\S]*?)<\/p>/gu)].map(
    (match) => match[1]!.replace(/[ \t\n]+/gu, " ").trim(),
  );
}

export function renderViewWithConfig(
  source: string,
  config: ParserConfig,
  props: Omit<WikitextViewProps, "snapshot"> = {},
  prepareOptions: WikitextPrepareOptions = {},
): string {
  return renderToStaticMarkup(
    createElement(WikitextView, {
      snapshot: prepareWikitext(parse(source, { config }), {
        ...TEST_PREPARE_OPTIONS,
        ...prepareOptions,
      }),
      ...props,
    }),
  );
}

function oracleJson(
  source: string,
  config: ParserConfig = MEDIAWIKI_CONFIG,
  pageName = "Demo",
): OracleNode {
  return NodeParser.parse(source, false, PARSE_MAX_STAGE, cloneConfig(config), pageName).json();
}

export function oracleHtml(source: string, config: ParserConfig = MEDIAWIKI_CONFIG): string {
  return NodeParser.parse(source, false, PARSE_MAX_STAGE, cloneConfig(config), "Demo").toHtml();
}

function flattenOracle(node: OracleNode, path = "0"): Array<{ node: OracleNode; path: string }> {
  const result = [{ node, path }];
  for (const [index, child] of (node.childNodes ?? []).entries()) {
    result.push(...flattenOracle(child, `${path}.${index}`));
  }
  return result;
}

export interface RangeDifference {
  path: string;
  type: string;
  actualPath: string;
  actualType: string;
  expected: [number, number];
  actual: [number, number];
  zeroLength: boolean;
}

function flattenSyntax(
  root: WikitextSyntaxNode,
  path = "0",
): Array<{ node: WikitextSyntaxNode; path: string }> {
  const result = [{ node: root, path }];
  for (const [index, child] of root.children.entries()) {
    result.push(...flattenSyntax(child, `${path}.${index}`));
  }
  return result;
}

export function compareSyntaxRanges(
  doc: WikitextParsedSnapshot,
  config?: ParserConfig,
  pageName = "Demo",
): RangeDifference[] {
  if (!doc.syntax) {
    throw new Error("compareSyntaxRanges requires retainSyntax.");
  }
  const oracle = oracleJson(doc.source, config, pageName);
  const differences: RangeDifference[] = [];
  const oracleNodes = flattenOracle(oracle);
  const actualNodes = flattenSyntax(doc.syntax);

  for (let index = 0; index < Math.max(oracleNodes.length, actualNodes.length); index++) {
    const expected = oracleNodes[index];
    const actual = actualNodes[index];
    if (!expected || !actual) {
      differences.push({
        path: expected?.path ?? actual?.path ?? String(index),
        type: expected ? (expected.node.type ?? "text") : "missing",
        actualPath: actual?.node.id ?? "missing",
        actualType: actual?.node.type ?? "missing",
        expected: expected?.node.range ?? [-1, -1],
        actual: actual?.node.range ? [actual.node.range[0], actual.node.range[1]] : [-1, -1],
        zeroLength: false,
      });
      continue;
    }
    const expectedRange = expected.node.range ?? [-1, -1];
    const actualRange: [number, number] = [actual.node.range[0], actual.node.range[1]];
    const expectedType = expected.node.type ?? "text";
    if (
      expected.path !== actual.path ||
      expected.path !== actual.node.id ||
      expectedType !== actual.node.type ||
      expectedRange[0] !== actualRange[0] ||
      expectedRange[1] !== actualRange[1]
    ) {
      differences.push({
        path: expected.path,
        type: expectedType,
        actualPath: actual.node.id,
        actualType: actual.node.type,
        expected: expectedRange,
        actual: actualRange,
        zeroLength: expectedRange[0] === expectedRange[1],
      });
    }
  }
  return differences;
}

export function compareRanges(
  source: string,
  config?: ParserConfig,
  pageName = "Demo",
): RangeDifference[] {
  const normalized = source.replace(/\r\n?/gu, "\n");
  const doc = parse(normalized, config ? { config, pageName } : { pageName });
  return compareSyntaxRanges(doc, config, pageName);
}
