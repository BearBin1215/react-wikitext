import { WikitextParseError } from "../ast/errors";
import { assignSemanticIds } from "../ast/ids";
import { enableQueryCache } from "../ast/nodeIndex";
import {
  AST_SCHEMA_VERSION,
  SYNTAX_SCHEMA_VERSION,
  type SyntaxRootRecord,
  type WikitextDiagnostic,
  type WikitextRoot,
  type WikitextSyntaxRoot,
} from "../ast/model";
import { buildSemanticTree } from "../normalize/build";
import { resolveParseLimits, type ResolvedParseLimits } from "../ast/limits";
import { normalizeSource } from "../ast/source";
import {
  createSourceGraphBuilder,
  hashText,
  inputSourceId,
  normalizationSegments,
  normalizedSourceId,
} from "../ast/sourceGraph/graph";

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
import { validateSyntaxTree } from "../ast/validateSyntax";
import { createPositionIndex, type PositionIndex } from "../ast/position";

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
  positions = createPositionIndex(source),
): WikitextRoot {
  try {
    const ast = buildSemanticTree(syntax, source, {
      positions,
      maxDepth: limits.maxDepth,
      countReconstructedFormat: semanticNodeCounter(limits.maxSemanticNodes),
      diagnostics,
      sourceId,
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
  return createParser(
    {
      name: adapter.name,
      version: adapter.version,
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

interface SyntaxCompiler {
  readonly name: string;
  readonly version: string;
  scanForBuild?(context: ScanInput): SyntaxRootRecord;
  scan(context: ScanInput, positions: PositionIndex): WikitextSyntaxRoot;
}

export function createParser(
  adapter: SyntaxCompiler,
  options: CreateParserOptions,
): WikitextParser {
  const defaults = { ...options.defaults };
  // 创建时先校验一次默认预算，避免非法配置延迟到解析阶段才以别的错误类型出现。
  resolveParseLimits(defaults);
  const key = options.key ?? `${adapter.name}@${adapter.version}`;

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
    if (program.source.length > limits.maxSourceLength) {
      throw new WikitextParseError(
        "SOURCE_TOO_LONG",
        `Source length ${program.source.length} exceeds the limit of ${limits.maxSourceLength}.`,
      );
    }
    // 低预算不能绕过检查：缓存程序也要按本次生效预算重新校验。
    if (
      limits.maxSyntaxNodes < program.limits.maxSyntaxNodes ||
      limits.maxDepth < program.limits.maxDepth
    ) {
      validateSyntaxTree(program.syntax, program.source, limits);
    }
    const diagnostics = buildOptions.diagnostics ?? [];
    return buildAst(program.syntax, program.source, program.sourceId, limits, diagnostics);
  };

  return {
    name: adapter.name,
    version: adapter.version,
    key,
    resolveOptions,
    compile,
    build,
    parse(source, parseOptions = {}) {
      const { pageName, retainSyntax, ...limits } = resolveOptions(parseOptions);
      const normalized = normalizeSource(source, limits.maxSourceLength);
      const pageKey = pageName ?? "page";
      const revision = hashText(source);
      const inputId = inputSourceId(pageKey, revision);
      const normalizedId = normalizedSourceId(pageKey, revision);

      const builder = createSourceGraphBuilder();
      builder.addSource({
        id: inputId,
        key: pageKey,
        revision,
        role: "input",
        text: source,
        ...(pageName === undefined ? {} : { title: pageName }),
      });
      builder.addSource({
        id: normalizedId,
        key: pageKey,
        revision,
        role: "normalized",
        text: normalized.source,
        ...(pageName === undefined ? {} : { title: pageName }),
      });
      for (const segment of normalizationSegments(source, inputId, normalizedId)) {
        builder.addSegment(segment);
      }

      const positions = createPositionIndex(normalized.source);
      const syntax = retainSyntax
        ? compileNormalized(adapter.scan, normalized.source, pageName, limits, positions)
        : undefined;
      const records =
        syntax ??
        compileNormalized(
          adapter.scanForBuild ?? adapter.scan,
          normalized.source,
          pageName,
          limits,
          positions,
        );
      const diagnostics: WikitextDiagnostic[] = [];
      const ast = buildAst(
        records,
        normalized.source,
        normalizedId,
        limits,
        diagnostics,
        positions,
      );

      return {
        kind: "parsed",
        id: normalizedId,
        activeSourceId: normalizedId,
        graph: builder.finalize(),
        source: normalized.source,
        ast,
        ...(syntax ? { syntax } : {}),
        meta: {
          astSchemaVersion: AST_SCHEMA_VERSION,
          ...(retainSyntax ? { syntaxSchemaVersion: SYNTAX_SCHEMA_VERSION } : {}),
          parser: adapter.name,
          parserVersion: adapter.version,
          ...(pageName === undefined ? {} : { pageName }),
          sourceNormalized: normalized.normalized,
          originalLength: normalized.originalLength,
          limits,
          retainSyntax,
        },
        diagnostics,
      };
    },
  };
}
