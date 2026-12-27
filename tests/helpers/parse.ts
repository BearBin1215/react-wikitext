import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createWikiparser,
  parseWikitext,
  type WikitextParsedSnapshot,
  type WikitextParseOptions,
  type WikitextParser,
} from "react-wikitext/parse";
import { MEDIAWIKI_CONFIG, type ParserConfig } from "react-wikitext/configs";
import { normalizeConfig } from "@/site/config";
import { prepareWikitext, type WikitextPrepareOptions } from "react-wikitext/hast";
import { WikitextView, type WikitextViewProps } from "react-wikitext/view";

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
  return [...renderView(source).matchAll(/<p>([\s\S]*?)<\/p>/gu)].map((match) =>
    match[1]!.replace(/[ \t\n]+/gu, " ").trim(),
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
