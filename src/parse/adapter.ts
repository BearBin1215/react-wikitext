import { WikitextParseError } from "../ast/errors";
import type { WikitextSyntaxNode, WikitextSyntaxRoot } from "../ast/model";
import {
  createWikitextParser,
  type WikitextParseOptions,
  type WikitextParser,
  type WikitextParserAdapter,
} from "../parser";
import { hashText } from "../ast/sourceGraph/graph";
import { normalizeConfig } from "../configs/config";
import type { ParserConfig } from "../configs/types";
import { buildSyntaxTree } from "./buildSyntax";
import { getBrowserParser, PARSE_MAX_STAGE, PARSER_NAME, PARSER_VERSION } from "./loadParser";
import { alignTableSyntax } from "./mediawikiCompatibility";

interface ControlMarkers {
  readonly nul?: string;
  readonly del?: string;
}

const NUL = String.fromCharCode(0);
const DEL = String.fromCharCode(0x7f);

/** 上游解析器用 NUL 和 DEL 作内部标记；解析前暂时替换源码中的同值字符。 */
function controlMarkers(source: string, needsNul: boolean, needsDel: boolean): ControlMarkers {
  const used = new Set(source);
  let nul: string | undefined;
  let del: string | undefined;
  let remaining = Number(needsNul) + Number(needsDel);
  const ranges = [
    [0xe000, 0xf8ff],
    [0xfdd0, 0xfdef],
    [0xfffe, 0xffff],
  ] as const;
  for (const [start, end] of ranges) {
    for (let code = start; code <= end && remaining > 0; code++) {
      const marker = String.fromCharCode(code);
      if (used.has(marker)) continue;
      if (needsNul && !nul) {
        nul = marker;
        remaining--;
      } else if (needsDel && !del) {
        del = marker;
        remaining--;
      }
    }
    if (remaining === 0) break;
  }
  if (remaining > 0) {
    throw new WikitextParseError(
      "PARSE_FAILED",
      "The source uses every available single-unit marker for shielding control characters.",
    );
  }
  return { nul, del };
}

function shieldControlCharacters(source: string): {
  readonly source: string;
  readonly markers?: ControlMarkers;
} {
  const needsNul = source.includes(NUL);
  const needsDel = source.includes(DEL);
  if (!needsNul && !needsDel) {
    return { source };
  }
  const markers = controlMarkers(source, needsNul, needsDel);
  let shieldedSource = source;
  if (markers.nul) shieldedSource = shieldedSource.replaceAll(NUL, markers.nul);
  if (markers.del) shieldedSource = shieldedSource.replaceAll(DEL, markers.del);
  return { source: shieldedSource, markers };
}

function restoreControlMarkers(value: string, markers: ControlMarkers | undefined): string {
  if (
    !markers ||
    (!(markers.nul && value.includes(markers.nul)) && !(markers.del && value.includes(markers.del)))
  ) {
    return value;
  }
  let restored = value;
  if (markers.nul) restored = restored.replaceAll(markers.nul, NUL);
  if (markers.del) restored = restored.replaceAll(markers.del, DEL);
  return restored;
}

function restoreSyntaxMarkers(
  root: WikitextSyntaxRoot,
  markers: ControlMarkers | undefined,
): WikitextSyntaxRoot {
  if (!markers) return root;
  const visit = (node: WikitextSyntaxNode): WikitextSyntaxNode => ({
    ...node,
    props: Object.fromEntries(
      Object.entries(node.props).map(([key, value]) => [
        key,
        typeof value === "string" ? restoreControlMarkers(value, markers) : value,
      ]),
    ),
    attributes: node.attributes.map((attribute) => ({
      ...attribute,
      value: attribute.value === null ? null : restoreControlMarkers(attribute.value, markers),
    })),
    children: node.children.map(visit),
  });
  return visit(root) as WikitextSyntaxRoot;
}

/** 创建默认解析器时的选项。 */
export interface CreateWikiparserOptions {
  /** 站点配置；工厂创建时会深拷贝并固定下来，后续修改原对象不会影响解析器。 */
  readonly config?: ParserConfig;
  /** 每次解析使用的默认选项。 */
  readonly defaults?: WikitextParseOptions;
}

/** 上游默认配置缺少部分 `#函数` 别名；在默认适配器快照中补齐，不改写共享配置。 */
const PARSER_FUNCTION_ALIASES = [
  "#urlencode",
  "#lc",
  "#uc",
  "#lcfirst",
  "#ucfirst",
  "#padleft",
  "#padright",
] as const;

function addParserFunctionAliases(config: ParserConfig): void {
  for (const entry of config.parserFunction.slice(0, 2)) {
    const aliases = entry as Record<string, unknown>;
    for (const name of PARSER_FUNCTION_ALIASES) {
      if (aliases[name] === undefined) {
        aliases[name] = name.slice(1);
      }
    }
  }
}

/**
 * 默认上游适配器：把 wikiparser-node 浏览器 bundle 的 token 树转换为
 * 本包定义的源码语法树。上游配置由这个适配器保存。
 * @param config 站点配置。
 */
function createWikiparserAdapter(config: ParserConfig): WikitextParserAdapter {
  addParserFunctionAliases(config);
  return {
    name: PARSER_NAME,
    version: PARSER_VERSION,
    parse(source, context) {
      const parser = getBrowserParser();
      const shielded = shieldControlCharacters(source);
      const parserSource = shielded.source;
      let rootToken;
      try {
        rootToken = parser.parse(parserSource, false, PARSE_MAX_STAGE, config, context.pageName);
      } catch (error) {
        if (error instanceof WikitextParseError) {
          throw error;
        }
        throw new WikitextParseError(
          "PARSE_FAILED",
          "wikiparser-node failed to parse the source.",
          { cause: error },
        );
      }
      if (!rootToken || typeof rootToken.toString !== "function") {
        throw new WikitextParseError(
          "PARSE_FAILED",
          "wikiparser-node returned an invalid token tree.",
        );
      }
      const syntax = buildSyntaxTree(rootToken, parserSource, context.limits);
      try {
        const aligned = alignTableSyntax(
          syntax,
          parserSource,
          (probeSource) =>
            parser.parse(probeSource, false, PARSE_MAX_STAGE, config, context.pageName),
          context.limits ?? {},
        );
        return restoreSyntaxMarkers(aligned, shielded.markers);
      } catch (error) {
        if (error instanceof WikitextParseError) throw error;
        throw new WikitextParseError(
          "PARSE_FAILED",
          "wikiparser-node failed to apply MediaWiki syntax compatibility.",
          { cause: error },
        );
      }
    },
  };
}

/**
 * 使用默认配置或显式站点配置创建解析器。
 * 配置会在创建时固定；更换配置需要创建新的解析器。
 * @param options 站点配置与默认解析选项。
 * @throws 配置缺失字段或形状非法时抛 `WikitextParseError`（`INVALID_CONFIG`）。
 */
export function createWikiparser(options: CreateWikiparserOptions = {}): WikitextParser {
  const config = normalizeConfig(options.config);
  // 配置快照进入解析器身份：不同站点配置不能共用语法缓存。
  const configKey = hashText(JSON.stringify(config));
  const adapter = createWikiparserAdapter(config);
  return createWikitextParser(adapter, {
    defaults: options.defaults,
    key: `${adapter.name}@${adapter.version}:${configKey}`,
  });
}

let defaultParser: WikitextParser | undefined;

/** 默认配置的共享 parser；只供 `parseWikitext` 使用。 */
function getDefaultParser(): WikitextParser {
  defaultParser ??= createWikiparser();
  return defaultParser;
}

/**
 * 简洁入口：用默认配置的解析器解析源码，适合一次性渲染。
 * @param source 待解析的源码。
 * @param options 解析选项。
 */
export function parseWikitext(source: string, options: WikitextParseOptions = {}) {
  return getDefaultParser().parse(source, options);
}
