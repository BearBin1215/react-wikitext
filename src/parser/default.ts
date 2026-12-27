import { version } from "../../package.json";
import { PREPROCESSOR, type Preprocessor } from "../syntax/preprocess";
import { resolveTitle } from "../site/title";
import { scanCalls, scanSyntax } from "./scanner/scan";
import { createParser } from "./factory";
import type { WikitextParseOptions, WikitextParser } from "./types";
import { hashText } from "../core/source/graph";
import { normalizeConfig } from "../site/config";
import type { ParserConfig } from "../site/types";

/** 创建默认解析器时的选项。 */
export interface CreateWikiparserOptions {
  /** 站点配置；工厂创建时会深拷贝并固定下来，后续修改原对象不会影响解析器。 */
  readonly config?: ParserConfig;
  /** 每次解析使用的默认选项。 */
  readonly defaults?: WikitextParseOptions;
}

const FUNCTIONS_WITH_OPTIONAL_HASH = [
  "urlencode",
  "lc",
  "uc",
  "lcfirst",
  "ucfirst",
  "padleft",
  "padright",
];

/** 只为站点已启用的函数补充 # 写法，沿用原有的大小写规则和规范名。 */
function addParserFunctionAliases(config: ParserConfig): void {
  const [insensitive, sensitive] = config.parserFunction;
  const aliases: [Record<string, string>, Record<string, string>] = [{}, {}];
  for (const name of FUNCTIONS_WITH_OPTIONAL_HASH) {
    const key = "#" + name;
    const index = Object.hasOwn(sensitive, name) ? 1 : 0;
    const canonical = config.parserFunction[index][name];
    if (!canonical || !config.functionHook.includes(canonical)) continue;
    if (index === 0 && Object.hasOwn(sensitive, key)) continue;
    if (index === 1 && Object.hasOwn(insensitive, key)) continue;
    aliases[index][key] = canonical;
  }
  // 显式配置优先。自动补齐和手工指定同义别名生成一致的配置快照。
  config.parserFunction[0] = { ...aliases[0], ...insensitive };
  config.parserFunction[1] = { ...aliases[1], ...sensitive };
}

/**
 * 使用默认配置或显式站点配置创建解析器。
 * 配置会在创建时固定；更换配置需要创建新的解析器。
 * @param options 站点配置与默认解析选项。
 * @throws 配置缺失字段或形状非法时抛 `WikitextParseError`（`INVALID_CONFIG`）。
 */
export function createWikiparser(options: CreateWikiparserOptions = {}): WikitextParser {
  const config = normalizeConfig(options.config);
  config.ext = config.ext.map((name) => name.toLowerCase());
  addParserFunctionAliases(config);
  // 配置快照进入解析器身份：不同站点配置不能共用语法缓存。
  const configKey = hashText(JSON.stringify(config));
  const name = "react-wikitext";
  const normalizeTitle = (value: string) => resolveTitle(config, value)?.name.replaceAll("_", " ");
  const parser = createParser(
    {
      name,
      version,
      normalizeTitle,
      extensionTags: config.ext,
      scanForBuild: (context) => scanSyntax(config, context),
      scan: (context, positions) => scanSyntax(config, context, positions),
    },
    {
      defaults: options.defaults,
      key: `${name}@${version}:${configKey}`,
    },
  );
  const preprocessor: Preprocessor = {
    compile: parser.compile,
    scanCalls: (source, pageName, limits) => scanCalls(config, { source, pageName, limits }),
    normalizeTitle,
  };
  Object.defineProperty(parser.resolveOptions, PREPROCESSOR, { value: preprocessor });
  return parser;
}

let defaultParser: WikitextParser | undefined;

/**
 * 简洁入口：用默认配置的解析器解析源码，适合一次性渲染。
 * @param source 待解析的源码。
 * @param options 解析选项。
 */
export function parseWikitext(source: string, options: WikitextParseOptions = {}) {
  defaultParser ??= createWikiparser();
  return defaultParser.parse(source, options);
}
