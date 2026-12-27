import { hashText } from "react-wikitext/ast";
import {
  createTemplateTableProvider,
  createWikitextCompiler,
  type WikitextCompiler,
} from "react-wikitext/expand";
import {
  createWikiparser,
  type WikitextParseOptions,
  type WikitextParser,
} from "react-wikitext/parse";
import { PARSER_CONFIGS, type ParserConfigKey } from "./configs";
import { createFallbackParser, MOCK_TEMPLATES } from "./fixtures";
import { serializeParseError } from "./errors";
import type { ParsePayload, ParseRequest, ParseResponse } from "./protocol";

const parsers = new Map<ParserConfigKey, WikitextParser>();
const compilers = new Map<string, WikitextCompiler>();

function parserFor(configKey: ParserConfigKey): WikitextParser {
  let parser = parsers.get(configKey);
  if (!parser) {
    parser = createWikiparser({ config: PARSER_CONFIGS[configKey] });
    parsers.set(configKey, parser);
  }
  return parser;
}

function compilerFor(configKey: ParserConfigKey, fallback: boolean): WikitextCompiler {
  const key = `${configKey}:${fallback ? "fallback" : "plain"}`;
  let compiler = compilers.get(key);
  if (!compiler) {
    const parser = parserFor(configKey);
    compiler = createWikitextCompiler({
      parser: fallback ? createFallbackParser(parser) : parser,
      provider: createTemplateTableProvider({
        key: "playground:offline",
        revision: "playground-v1",
        templates: MOCK_TEMPLATES,
      }),
    });
    compilers.set(key, compiler);
  }
  return compiler;
}

export function buildParseOptions(
  request: Pick<ParseRequest, "pageName" | "maxSourceLength" | "maxNodeCount">,
): WikitextParseOptions {
  return {
    pageName: request.pageName,
    retainSyntax: true,
    ...(request.maxSourceLength === undefined ? {} : { maxSourceLength: request.maxSourceLength }),
    ...(request.maxNodeCount === undefined ? {} : { maxSemanticNodes: request.maxNodeCount }),
  };
}

async function parse(request: ParseRequest): Promise<ParsePayload> {
  const options = buildParseOptions(request);
  if (request.expandTemplates) {
    const { pageName, ...parseOptions } = options;
    const { snapshot, status } = await compilerFor(
      request.configKey,
      request.expandFallback,
    ).compile(
      {
        key: `playground:${request.configKey}`,
        revision: hashText(request.source),
        text: request.source,
      },
      { pageName, parseOptions },
    );
    return { doc: snapshot, expansion: status };
  }
  return { doc: parserFor(request.configKey).parse(request.source, options) };
}

export async function runParse(request: ParseRequest): Promise<ParseResponse> {
  const { id } = request;
  const start = performance.now();
  const duration = () => Math.round((performance.now() - start) * 10) / 10;
  try {
    const payload = await parse(request);
    return { id, ok: true, payload, durationMs: duration() };
  } catch (error) {
    return { id, ok: false, error: serializeParseError(error), durationMs: duration() };
  }
}
