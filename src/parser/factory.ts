import { WikitextParseError } from "../core/errors";
import { assignSemanticIds } from "../ast/ids";
import { enableQueryCache } from "../ast/nodeIndex";
import { AST_SCHEMA_VERSION, type WikitextRoot } from "../ast/model";
import {
  SYNTAX_SCHEMA_VERSION,
  type SyntaxRootRecord,
  type WikitextSyntaxRoot,
} from "../syntax/model";
import type { WikitextDiagnostic } from "../core/diagnostic";
import { buildSemanticTree } from "./normalize/build";
import { resolveParseLimits, type ResolvedParseLimits } from "../core/limits";
import { assertSourceLength, normalizeSource } from "../core/source/normalize";
import { createPageGraph, hashText, normalizedSourceId } from "../core/source/graph";
import { isStringArray } from "../core/guards";

import type {
  CreateParserOptions,
  WikitextBuildOptions,
  WikitextCompileOptions,
  WikitextParseOptions,
  WikitextParser,
  WikitextParserAdapter,
  WikitextParserContext,
  WikitextParserLimits,
  WikitextResolvedParseOptions,
  WikitextSyntaxProgram,
} from "./types";
import { validateSyntaxTree } from "../syntax/validate";
import { createPositionIndex, type PositionIndex } from "../core/source/position";

function semanticNodeCounter(limit: number): () => void {
  let count = 0;
  return () => {
    if (++count > limit) {
      throw new WikitextParseError(
        "SOURCE_TOO_COMPLEX",
        `Semantic node count exceeds the limit of ${limit}.`,
      );
    }
  };
}

function buildAst(
  syntax: SyntaxRootRecord,
  source: string,
  sourceId: string,
  limits: ResolvedParseLimits,
  diagnostics: WikitextDiagnostic[],
  normalizeTitle: SyntaxCompiler["normalizeTitle"],
  positions = createPositionIndex(source),
): WikitextRoot {
  try {
    const ast = buildSemanticTree(syntax, source, {
      positions,
      maxDepth: limits.maxDepth,
      countReconstructedFormat: semanticNodeCounter(limits.maxSemanticNodes),
      diagnostics,
      sourceId,
      normalizeTitle,
    });
    assignSemanticIds(ast, limits);
    enableQueryCache(ast);
    return ast;
  } catch (error) {
    if (error instanceof WikitextParseError) {
      throw error;
    }
    throw new WikitextParseError("PARSE_FAILED", "Failed to build the semantic tree.", {
      cause: error,
    });
  }
}

/**
 * 用适配器创建解析器；解析器负责归一化源码、编译语法树、构建语义树并检查各项上限。
 * @param adapter 负责生成源码语法树的适配器。
 * @param options 创建选项，可以指定每次解析使用的默认值与缓存身份。
 */
export function createWikitextParser(
  adapter: WikitextParserAdapter,
  options: CreateParserOptions = {},
): WikitextParser {
  if (
    !adapter ||
    typeof adapter.parse !== "function" ||
    typeof adapter.name !== "string" ||
    typeof adapter.version !== "string"
  ) {
    throw new WikitextParseError(
      "PARSE_FAILED",
      "Parser adapter must provide name, version and parse().",
    );
  }
  const { extensionTags } = adapter;
  if (extensionTags !== undefined && !isStringArray(extensionTags)) {
    throw new WikitextParseError("INVALID_CONFIG", "extensionTags must be an array of tag names.");
  }
  return createParser(
    {
      name: adapter.name,
      version: adapter.version,
      extensionTags: extensionTags && [...extensionTags],
      scan(context, positions) {
        const syntax = adapter.parse(context.source, { ...context, limits: { ...context.limits } });
        validateSyntaxTree(syntax, context.source, context.limits, positions);
        return syntax;
      },
    },
    options,
  );
}

/** 内置扫描器在构造时检查预算，自定义适配器在交付语法树时校验。 */
export interface ScanInput extends WikitextParserContext {
  readonly limits: WikitextParserLimits;
}

interface SyntaxCompiler extends Pick<WikitextParserAdapter, "name" | "version" | "extensionTags"> {
  normalizeTitle?(value: string): string | undefined;
  scanForBuild?(context: ScanInput): SyntaxRootRecord;
  scan(context: ScanInput, positions: PositionIndex): WikitextSyntaxRoot;
}

export function createParser(
  adapter: SyntaxCompiler,
  options: CreateParserOptions,
): WikitextParser {
  const defaults = { ...options.defaults };
  const { extensionTags } = adapter;
  // 创建时先校验一次默认预算，避免非法配置延迟到解析阶段才以别的错误类型出现。
  resolveParseLimits(defaults);
  const identity = `${adapter.name}@${adapter.version}`;
  const key =
    options.key ??
    (extensionTags ? `${identity}:${hashText(JSON.stringify(extensionTags))}` : identity);

  const resolveOptions = (
    parseOptions: WikitextParseOptions = {},
  ): WikitextResolvedParseOptions => {
    const limits = resolveParseLimits(defaults, parseOptions);
    const pageName = parseOptions.pageName ?? defaults.pageName;
    return {
      ...limits,
      ...(pageName === undefined ? {} : { pageName }),
      retainSyntax: parseOptions.retainSyntax ?? defaults.retainSyntax ?? false,
    };
  };

  /** 在已归一化源码上编译语法树；`parse` 与 `compile` 共用同一条实现。 */
  const compileNormalized = <T extends SyntaxRootRecord>(
    scan: (context: ScanInput, positions: PositionIndex) => T,
    source: string,
    pageName: string | undefined,
    limits: ResolvedParseLimits,
    positions = createPositionIndex(source),
  ): T => {
    try {
      return scan(
        {
          source,
          ...(pageName === undefined ? {} : { pageName }),
          limits: {
            maxSyntaxNodes: limits.maxSyntaxNodes,
            maxDepth: limits.maxDepth,
          },
        },
        positions,
      );
    } catch (error) {
      if (error instanceof WikitextParseError) {
        throw error;
      }
      throw new WikitextParseError("PARSE_FAILED", `${adapter.name} failed to parse the source.`, {
        cause: error,
      });
    }
  };

  const compile = (
    source: string,
    compileOptions: WikitextCompileOptions = {},
  ): WikitextSyntaxProgram => {
    const limits = resolveParseLimits(defaults, compileOptions);
    const pageName = compileOptions.pageName ?? defaults.pageName;
    const normalized = normalizeSource(source, limits.maxSourceLength);
    const sourceId =
      compileOptions.sourceId ??
      normalizedSourceId(
        compileOptions.key ?? pageName ?? "page",
        compileOptions.revision ?? hashText(source),
      );
    const syntax = compileNormalized(adapter.scan, normalized.source, pageName, limits);
    return { source: normalized.source, syntax, sourceId, limits };
  };

  const build = (
    program: WikitextSyntaxProgram,
    buildOptions: WikitextBuildOptions = {},
  ): WikitextRoot => {
    const limits = resolveParseLimits(defaults, buildOptions);
    // 缓存程序也要满足本次构建的预算。
    assertSourceLength(program.source.length, limits.maxSourceLength);
    if (
      limits.maxSyntaxNodes < program.limits.maxSyntaxNodes ||
      limits.maxDepth < program.limits.maxDepth
    ) {
      validateSyntaxTree(program.syntax, program.source, limits);
    }
    const diagnostics = buildOptions.diagnostics ?? [];
    return buildAst(
      program.syntax,
      program.source,
      program.sourceId,
      limits,
      diagnostics,
      adapter.normalizeTitle,
    );
  };

  return {
    name: adapter.name,
    version: adapter.version,
    key,
    ...(extensionTags && { extensionTags: Object.freeze(extensionTags) }),
    resolveOptions,
    compile,
    build,
    parse(source, parseOptions = {}) {
      const { pageName, retainSyntax, ...limits } = resolveOptions(parseOptions);
      const graph = createPageGraph(
        source,
        { key: pageName ?? "page", title: pageName },
        limits.maxSourceLength,
      );
      const { id: normalizedId, text } = graph.sources[1];
      const positions = createPositionIndex(text);
      const syntax = retainSyntax
        ? compileNormalized(adapter.scan, text, pageName, limits, positions)
        : undefined;
      const records =
        syntax ??
        compileNormalized(adapter.scanForBuild ?? adapter.scan, text, pageName, limits, positions);
      const diagnostics: WikitextDiagnostic[] = [];
      const ast = buildAst(
        records,
        text,
        normalizedId,
        limits,
        diagnostics,
        adapter.normalizeTitle,
        positions,
      );

      return {
        kind: "parsed",
        id: normalizedId,
        activeSourceId: normalizedId,
        graph,
        source: text,
        ast,
        ...(syntax ? { syntax } : {}),
        meta: {
          astSchemaVersion: AST_SCHEMA_VERSION,
          ...(retainSyntax ? { syntaxSchemaVersion: SYNTAX_SCHEMA_VERSION } : {}),
          parser: adapter.name,
          parserVersion: adapter.version,
          ...(pageName === undefined ? {} : { pageName }),
          sourceNormalized: text !== source,
          originalLength: source.length,
          limits,
          retainSyntax,
        },
        diagnostics,
      };
    },
  };
}
