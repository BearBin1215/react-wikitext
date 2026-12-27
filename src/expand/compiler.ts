import { WikitextExpandError, type WikitextExpandErrorCode } from "../core/errors";
import { resolveParseLimits, type ResolvedParseLimits } from "../core/limits";
import { enableQueryCache } from "../ast/nodeIndex";
import { AST_SCHEMA_VERSION, type WikitextRoot } from "../ast/model";
import {
  COMPILATION_SCHEMA_VERSION,
  type WikitextCompilation,
  type WikitextCompilationDependency,
  type WikitextCompilationStats,
  type WikitextCompilationStatus,
} from "../snapshots/compilation";
import {
  SYNTAX_SCHEMA_VERSION,
  type WikitextSyntaxNode,
  type WikitextSyntaxRoot,
} from "../syntax/model";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { WikitextParsedMeta, WikitextParsedSnapshot } from "../snapshots/parsed";
import type { WikitextParser, WikitextSyntaxProgram } from "../parser/types";
import {
  DEFAULT_MAX_INVOCATION_RECORDS,
  DEFAULT_MAX_SEGMENTS,
  DEFAULT_MAX_SOURCES,
  copySourceSegment,
  createPageGraph,
  createSourceGraphBuilder,
  expandedSourceId,
  hashText,
} from "../core/source/graph";
import { outputText } from "../core/source/output";
import type { WikitextSourceSegment, WikitextTextSource } from "../core/source/types";
import { measureAsync, measureSync } from "../core/instrumentation";
import { createTitleResolver } from "./title";
import { assemble, recordInvocations } from "./assemble";
import { integerOption, invalid, limitsKey, resolveBudgets } from "./options";
import { compileSyntax, expansionExtensions, isFatalParserError } from "./syntax";
import { WikitextLruCache } from "./cache";
import { Evaluator, type TemplateProgram } from "./evaluate";
import { prepareTemplateSource } from "./include";
import {
  assertTemplateSnapshot,
  type WikitextTemplateProvider,
  type WikitextTemplateSnapshot,
  type WikitextTemplateSource,
} from "./provider";
import {
  raceAbort,
  releaseSnapshot,
  TemplateFetcher,
  throwIfAborted,
  type SharedFetchTasks,
} from "./scheduler";
import type {
  WikitextCompileCallOptions,
  WikitextCompiler,
  WikitextCompilerLimitsOptions,
  WikitextCompilerOptions,
  WikitextCompilerStats,
  WikitextInput,
} from "./types";

const DEFAULT_MAX_DIAGNOSTICS = 5_000;
const DEFAULT_MAX_TEMPLATE_BYTES = 16 * 1024 * 1024;
const DEFAULT_CACHE_ENTRIES = 500;
const DEFAULT_CACHE_BYTES = 16 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_BATCH_SIZE = 50;
const TITLE_CACHE_ENTRIES = 512;
/** 限制等待新依赖后的重新求值次数，防止需求持续增长。 */
const MAX_ROUNDS = 256;
/** LRU 使用固定结构权重估算字节数，不代表特定引擎的堆占用。 */
const SEGMENT_BYTES = 128;
const SYNTAX_NODE_BYTES = 256;
const SYNTAX_FIELD_BYTES = 64;

function entryBytes(text: string, overhead: number): number {
  return text.length * 2 + overhead;
}

/** 版本分量允许包含分隔符，缺省的模板版本由正文派生。 */
function templateRevision(
  snapshot: WikitextTemplateSnapshot,
  source: WikitextTemplateSource,
): string {
  return JSON.stringify([snapshot.revision, source.revision ?? hashText(source.source)]);
}

interface ProgramSources {
  readonly sources: readonly WikitextTextSource[];
  readonly segments: readonly WikitextSourceSegment[];
}

type TemplateProgramEntry = TemplateProgram & ProgramSources;

interface PageProgramEntry extends ProgramSources {
  readonly sources: readonly [WikitextTextSource, WikitextTextSource];
  readonly program: WikitextSyntaxProgram;
}

/** 仅在尝试入缓存时访问语法树，超过单条上限即可停止。相同的原文与归一化文本只计一次。 */
function programBytes(
  { sources, segments }: ProgramSources,
  root: WikitextSyntaxRoot,
  maxBytes: number,
): number {
  let size = 1_024 + segments.length * SEGMENT_BYTES;
  // 原文、归一化、嵌入过滤依次只可能缩短文本或修改换行，相同文本总是相邻。
  let previous: string | undefined;
  for (const { text } of sources) {
    if (text !== previous) size += text.length * 2;
    previous = text;
  }
  const stack: Array<readonly WikitextSyntaxNode[]> = [[root]];
  while (stack.length && size <= maxBytes) {
    const nodes = stack.pop()!;
    size += nodes.length * SYNTAX_NODE_BYTES;
    if (size > maxBytes) break;
    for (const node of nodes) {
      size += (node.attributes.length + (node.nameParts?.length ?? 0)) * SYNTAX_FIELD_BYTES;
      if (size > maxBytes) return size;
      if (node.children.length) stack.push(node.children);
    }
  }
  return size;
}

/**
 * 创建可复用的 wikitext 编译器。
 *
 * 实例固定 parser 与 provider，缓存与统计归实例所有。每次 compile
 * 使用独立的来源图、预算与取消域，模板获取按确定需求分批进行。
 * @param options 编译器配置。
 * @throws 配置缺失或非法时抛 `WikitextExpandError`（`INVALID_EXPAND_OPTIONS`）。
 * @example
 * ```ts
 * const compiler = createWikitextCompiler({
 *   parser: createWikiparser(),
 *   provider: createTemplateTableProvider({ key: "site", revision: "r1", templates }),
 * });
 * const compilation = await compiler.compile({ key: "page", revision: "r1", text });
 * ```
 */
export function createWikitextCompiler(options: WikitextCompilerOptions): WikitextCompiler {
  if (!options || typeof options !== "object") {
    invalid("createWikitextCompiler requires an options object.");
  }
  const parser: WikitextParser = options.parser;
  if (!parser || typeof parser.compile !== "function" || typeof parser.build !== "function") {
    invalid("The compiler requires a parser with compile() and build().");
  }
  const provider: WikitextTemplateProvider = options.provider;
  if (!provider || typeof provider.open !== "function") {
    invalid("The compiler requires a template provider with open().");
  }
  const extensions = expansionExtensions(parser);
  const profile = options.profile;
  const cacheEntries = integerOption(
    options.cache?.maxEntries,
    "cache.maxEntries",
    DEFAULT_CACHE_ENTRIES,
  );
  const cacheBytes = integerOption(options.cache?.maxBytes, "cache.maxBytes", DEFAULT_CACHE_BYTES);
  const concurrency = integerOption(
    options.fetch?.concurrency,
    "fetch.concurrency",
    DEFAULT_CONCURRENCY,
  );
  const batchSize = integerOption(options.fetch?.batchSize, "fetch.batchSize", DEFAULT_BATCH_SIZE);
  const limitOptions: WikitextCompilerLimitsOptions = options.limits ?? {};
  const maxSources = integerOption(
    limitOptions.maxSources,
    "limits.maxSources",
    DEFAULT_MAX_SOURCES,
  );
  const maxSegments = integerOption(
    limitOptions.maxSegments,
    "limits.maxSegments",
    DEFAULT_MAX_SEGMENTS,
  );
  const maxInvocationRecords = integerOption(
    limitOptions.maxInvocations,
    "limits.maxInvocations",
    DEFAULT_MAX_INVOCATION_RECORDS,
  );
  const maxDiagnostics = integerOption(
    limitOptions.maxDiagnostics,
    "limits.maxDiagnostics",
    DEFAULT_MAX_DIAGNOSTICS,
  );
  const maxTemplateBytes = integerOption(
    limitOptions.maxTemplateBytes,
    "limits.maxTemplateBytes",
    DEFAULT_MAX_TEMPLATE_BYTES,
  );

  const pageCache = new WikitextLruCache<PageProgramEntry>(cacheEntries, cacheBytes, (entry) =>
    programBytes(entry, entry.program.syntax, cacheBytes),
  );
  const programCache = new WikitextLruCache<TemplateProgramEntry>(
    cacheEntries,
    cacheBytes,
    (entry) => programBytes(entry, entry.syntax, cacheBytes),
  );
  const fetchCache = new WikitextLruCache<WikitextTemplateSource | null>(
    cacheEntries,
    cacheBytes,
    (entry) =>
      entry === null ? 8 : entryBytes(entry.source, 16 + (entry.revision?.length ?? 0) * 2),
  );
  // 旧编译可以继续求值，但不能订阅新批次或写入新一代的缓存。
  const createGeneration = () => {
    const shared: SharedFetchTasks = new Map();
    const titles = new WikitextLruCache<string | null>(TITLE_CACHE_ENTRIES, cacheBytes, (value) =>
      value === null ? 8 : entryBytes(value, 16),
    );
    return { shared, resolveTitle: createTitleResolver(parser, titles) };
  };
  let generation = createGeneration();
  let disposed = false;
  const activeCompiles = new Set<AbortController>();
  const totals = {
    compiles: 0,
    programHits: 0,
    programMisses: 0,
    programCompilations: 0,
    providerRequests: 0,
    batches: 0,
  };

  const invalidate = (): void => {
    generation = createGeneration();
    programCache.clear();
    pageCache.clear();
  };

  const pageProgram = (
    input: WikitextInput,
    pageName: string,
    limits: ResolvedParseLimits,
  ): PageProgramEntry => {
    const cacheKey = JSON.stringify([
      parser.key,
      limitsKey(limits),
      input.key,
      input.revision,
      pageName,
    ]);
    const cached = pageCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const { sources, segments } = measureSync("normalize", profile, () =>
      createPageGraph(
        input.text,
        { key: input.key, revision: input.revision, title: pageName },
        limits.maxSourceLength,
        maxSegments,
      ),
    );
    const normalized = sources[1];
    const program = measureSync("page-syntax", profile, () =>
      compileSyntax(parser, normalized.text, limits, { pageName, sourceId: normalized.id }),
    );
    const entry: PageProgramEntry = { program, sources, segments };
    pageCache.set(cacheKey, entry);
    return entry;
  };

  const templateProgram = (
    title: string,
    source: WikitextTemplateSource,
    snapshot: WikitextTemplateSnapshot,
    revision: string,
    pageName: string,
    limits: ResolvedParseLimits,
    cache: WikitextLruCache<TemplateProgramEntry> | undefined,
  ): { entry: TemplateProgramEntry; cached: boolean } => {
    const cacheKey = JSON.stringify([
      parser.key,
      limitsKey(limits),
      snapshot.key,
      revision,
      title,
      pageName,
    ]);
    const cached = cache?.get(cacheKey);
    if (cached) {
      return { entry: cached, cached: true };
    }
    const prepared = prepareTemplateSource(
      source.source,
      { key: snapshot.key, revision, title },
      limits.maxSourceLength,
      maxSegments,
      extensions,
    );
    const program = compileSyntax(parser, prepared.source.text, limits, {
      pageName: title,
      sourceId: prepared.source.id,
    });
    totals.programCompilations++;
    const entry: TemplateProgramEntry = { ...prepared, syntax: program.syntax };
    cache?.set(cacheKey, entry);
    return { entry, cached: false };
  };

  const compilePage = async (
    input: WikitextInput,
    callOptions: WikitextCompileCallOptions,
    signal: AbortSignal,
  ): Promise<WikitextCompilation> => {
    if (!input || typeof input !== "object") {
      invalid("compile requires an input object.");
    }
    if (typeof input.key !== "string" || !input.key) {
      invalid("input.key must be a non-empty string.");
    }
    if (typeof input.revision !== "string" || !input.revision) {
      invalid("input.revision must be a non-empty string.");
    }
    if (typeof input.text !== "string") {
      invalid("input.text must be a string.");
    }
    if (
      callOptions.failureMode !== undefined &&
      callOptions.failureMode !== "preserve" &&
      callOptions.failureMode !== "throw"
    ) {
      invalid('failureMode must be "preserve" or "throw".');
    }
    const started = Date.now();
    let resolved: ReturnType<WikitextParser["resolveOptions"]>;
    try {
      resolved = parser.resolveOptions(callOptions.parseOptions ?? {});
    } catch (error) {
      throw new WikitextExpandError(
        "INVALID_EXPAND_OPTIONS",
        error instanceof Error ? error.message : "Invalid parse options.",
        { cause: error },
      );
    }
    const limits = resolveParseLimits(resolved);
    const pageName = callOptions.pageName ?? input.key;
    const budgets = resolveBudgets(limits, callOptions.budget ?? {});
    const retainSyntax = callOptions.retainSyntax ?? resolved.retainSyntax;
    const failureMode = callOptions.failureMode ?? "preserve";
    const cycle = generation;
    const builder = createSourceGraphBuilder({
      maxSources,
      maxSegments,
      maxInvocations: maxInvocationRecords,
    });

    const page = pageProgram(input, pageName, limits);
    function registerSources({ sources, segments }: ProgramSources): void {
      for (const source of sources) builder.addSource(source);
      for (const segment of segments) builder.addSegment(segment);
    }
    registerSources(page);
    const [inputSource, normalizedSource] = page.sources;

    const opening = Promise.resolve(
      provider.open({
        key: input.key,
        revision: input.revision,
        pageName,
        signal,
      }),
    );
    const opened = await raceAbort(opening, signal, () => {
      // 提供方可能在取消后才返回快照，此时没有编译过程负责释放它。
      void opening.then(releaseSnapshot, () => undefined);
    });
    try {
      assertTemplateSnapshot(opened);
    } catch (error) {
      await raceAbort(releaseSnapshot(opened), signal);
      throw error;
    }
    let providerRequests = 0;
    const fetcher = new TemplateFetcher({
      snapshot: opened,
      getCache: () => (cycle === generation ? fetchCache : undefined),
      concurrency,
      batchSize,
      shared: cycle.shared,
      onRequest: (count) => {
        providerRequests += count;
        totals.providerRequests += count;
      },
    });

    const programs = new Map<string, TemplateProgramEntry>();
    const failures = new Map<string, { code: WikitextExpandErrorCode; cause?: unknown }>();
    const dependencies = new Map<string, WikitextCompilationDependency>();
    const diagnostics: WikitextDiagnostic[] = [];
    const pushDiagnostic = (diagnostic: WikitextDiagnostic): void => {
      if (diagnostics.length < maxDiagnostics) {
        diagnostics.push(diagnostic);
      }
    };
    let programHits = 0;
    let programMisses = 0;
    let batches = 0;
    let templateBytes = 0;

    const buildEvaluator = (): Evaluator =>
      new Evaluator({
        extensions,
        pageName,
        program: (title) => programs.get(title),
        failure: (title) => {
          const failure = failures.get(title);
          if (!failure) {
            return undefined;
          }
          return {
            code: failure.code,
            message:
              failure.code === "TEMPLATE_NOT_FOUND"
                ? `Template "${title}" was not found.`
                : failure.code === "TEMPLATE_RESOLVE_FAILED"
                  ? `Template provider failed for "${title}".`
                  : `Template "${title}" could not be compiled.`,
            ...(failure.cause === undefined ? {} : { cause: failure.cause }),
          };
        },
        normalizeTitle: (text, contextPageName) =>
          cycle.resolveTitle(text, contextPageName, limits),
        reportDiagnostic: pushDiagnostic,
        maxDepth: budgets.maxDepth,
        maxInvocations: budgets.maxInvocations,
        maxInvocationRecords,
        maxSegments,
        maxLength: budgets.maxExpandedLength,
        failureMode,
      });

    const evaluate = () =>
      measureSync("evaluate", profile, () =>
        buildEvaluator().evaluate(page.program.syntax, normalizedSource),
      );
    try {
      throwIfAborted(signal);
      let evaluation = evaluate();
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const { demands } = evaluation;
        if (demands.size === 0) break;
        throwIfAborted(signal);
        if (dependencies.size + demands.size > budgets.maxTemplates) {
          throw new WikitextExpandError(
            "EXPANSION_BUDGET_EXCEEDED",
            `The compilation reached the template limit of ${budgets.maxTemplates}.`,
          );
        }
        batches++;
        totals.batches++;
        // 下一轮需求取决于本轮获取并求值的模板，必须逐轮等待。
        // oxlint-disable-next-line eslint/no-await-in-loop
        const fetched = await measureAsync("fetch", profile, () =>
          fetcher.fetch(
            [...demands.keys()],
            (title, batchSignal) => ({
              title,
              pageName,
              ...demands.get(title)!,
              signal: batchSignal,
            }),
            signal,
          ),
        );
        throwIfAborted(signal);
        // 无论哪个标题已命中获取缓存，依赖与来源图都按求值时的需求顺序登记。
        for (const title of demands.keys()) {
          const result = fetched.get(title)!;
          if (result.ok) {
            templateBytes += result.source.source.length * 2;
            if (templateBytes > maxTemplateBytes) {
              throw new WikitextExpandError(
                "EXPANSION_TOO_LARGE",
                `Template sources exceed the byte limit of ${maxTemplateBytes}.`,
              );
            }
          }
          const revision = result.ok ? templateRevision(opened, result.source) : "";
          dependencies.set(title, {
            title,
            revision: result.ok ? (result.source.revision ?? revision) : "",
            found: result.ok,
            cached: result.cached,
          });
          if (!result.ok) {
            failures.set(title, {
              code: result.code,
              ...(result.cause === undefined ? {} : { cause: result.cause }),
            });
            continue;
          }
          let entry: TemplateProgramEntry;
          let cached: boolean;
          try {
            ({ entry, cached } = measureSync("template", profile, () =>
              templateProgram(
                title,
                result.source,
                opened,
                revision,
                pageName,
                limits,
                cycle === generation ? programCache : undefined,
              ),
            ));
          } catch (error) {
            if (isFatalParserError(error)) throw error;
            // 单个模板解析失败只影响该标题的调用点，不影响其他模板。
            failures.set(title, { code: "TEMPLATE_PARSE_FAILED", cause: error });
            continue;
          }
          if (cached) {
            programHits++;
            totals.programHits++;
          } else {
            programMisses++;
            totals.programMisses++;
          }
          programs.set(title, entry);
          registerSources(entry);
        }
        // 只保留最终一轮的诊断，使调用编号与实际装配的来源图一致。
        diagnostics.length = 0;
        evaluation = evaluate();
      }

      if (evaluation.demands.size > 0) {
        throw new WikitextExpandError(
          "UNRESOLVED_DEPENDENCY",
          "Template expansion did not converge; the dependency graph is too deep.",
        );
      }

      if (evaluation.output.length > budgets.maxExpandedLength) {
        // 超过硬上限时不能截断文本或伪造来源，整次编译失败。
        throw new WikitextExpandError(
          "EXPANSION_TOO_LARGE",
          `The expanded source exceeds the length limit of ${budgets.maxExpandedLength}.`,
          {
            location: {
              sourceId: normalizedSource.id,
              start: 0,
              end: normalizedSource.text.length,
            },
          },
        );
      }
      const expandedText = outputText(evaluation.output);
      const expandedId = expandedSourceId(input.key, input.revision, expandedText);
      const expandedSource = builder.addSource({
        id: expandedId,
        key: input.key,
        revision: input.revision,
        role: "expanded",
        text: expandedText,
        title: pageName,
      });
      measureSync("assemble", profile, () => {
        // 空页面没有可装配的输出片段。非空页面展开为空时只能依据调用记录定位。
        if (!normalizedSource.text && !expandedText) {
          builder.addSegment(copySourceSegment(normalizedSource.id, expandedId, 0));
        }
        assemble(builder, evaluation.output, expandedId);
        recordInvocations(builder, evaluation.invocations, evaluation.output.marks, expandedId);
      });

      const status: WikitextCompilationStatus = evaluation.partial ? "partial" : "complete";

      let finalAst: WikitextRoot;
      let finalSyntax: WikitextSyntaxRoot;
      let activeSource: WikitextTextSource;
      let attemptedSourceId: string | undefined;
      const parseDiagnostics: WikitextDiagnostic[] = [];
      try {
        const program = measureSync("final-syntax", profile, () =>
          compileSyntax(parser, expandedText, limits, { pageName, sourceId: expandedId }),
        );
        finalSyntax = program.syntax;
        finalAst = measureSync("build", profile, () =>
          parser.build(program, { ...limits, diagnostics: parseDiagnostics }),
        );
        activeSource = expandedSource;
      } catch (error) {
        if (isFatalParserError(error)) throw error;
        if ((error as { code?: unknown } | undefined)?.code === "SOURCE_TOO_LONG") {
          throw new WikitextExpandError(
            "EXPANSION_TOO_LARGE",
            "The expanded source exceeds the expanded length limit.",
            { cause: error },
          );
        }
        if (failureMode === "throw") {
          throw new WikitextExpandError(
            "FINAL_PARSE_FAILED",
            "The expanded source could not be parsed.",
            {
              cause: error,
              location: { sourceId: expandedId, start: 0, end: expandedText.length },
            },
          );
        }
        if (normalizedSource.text.length > budgets.maxExpandedLength) {
          // 回退快照本身超过展开长度上限时无法返回有效快照。
          throw new WikitextExpandError(
            "EXPANSION_TOO_LARGE",
            "The original source exceeds the expanded length limit, so no fallback snapshot can be returned.",
            { cause: error },
          );
        }
        attemptedSourceId = expandedId;
        pushDiagnostic({
          code: "FINAL_PARSE_FALLBACK",
          stage: "expand",
          severity: "error",
          message: `The expanded source could not be parsed; the original snapshot was returned. ${
            error instanceof Error ? error.message : String(error)
          }`,
          location: { sourceId: expandedId, start: 0, end: expandedText.length },
          related: [
            {
              location: {
                sourceId: normalizedSource.id,
                start: 0,
                end: normalizedSource.text.length,
              },
              message: "Original page source.",
              stage: "expand",
            },
          ],
        });
        const fallbackDiagnostics: WikitextDiagnostic[] = [];
        finalAst = measureSync("build", profile, () =>
          parser.build(page.program, { ...limits, diagnostics: fallbackDiagnostics }),
        );
        for (const diagnostic of fallbackDiagnostics) {
          pushDiagnostic(diagnostic);
        }
        finalSyntax = page.program.syntax;
        activeSource = normalizedSource;
      }
      for (const diagnostic of parseDiagnostics) {
        pushDiagnostic(diagnostic);
      }

      const meta: WikitextParsedMeta = {
        astSchemaVersion: AST_SCHEMA_VERSION,
        ...(retainSyntax ? { syntaxSchemaVersion: SYNTAX_SCHEMA_VERSION } : {}),
        parser: parser.name,
        parserVersion: parser.version,
        pageName,
        sourceNormalized: normalizedSource.text !== input.text,
        originalLength: input.text.length,
        limits,
        retainSyntax,
      };
      enableQueryCache(finalAst);
      const snapshot: WikitextParsedSnapshot = {
        kind: "parsed",
        id: activeSource.id,
        activeSourceId: activeSource.id,
        graph: builder.finalize(),
        source: activeSource.text,
        ast: finalAst,
        ...(retainSyntax ? { syntax: finalSyntax } : {}),
        meta,
        diagnostics,
      };

      const stats: WikitextCompilationStats = {
        providerRequests,
        batches,
        programCacheHits: programHits,
        programCacheMisses: programMisses,
        programCompilations: programMisses,
        invocationCount: evaluation.invocations.length,
        segmentCount: snapshot.graph.segments.length,
        sourceCount: snapshot.graph.sources.length,
        durationMs: Date.now() - started,
      };
      return {
        schemaVersion: COMPILATION_SCHEMA_VERSION,
        status: attemptedSourceId === undefined ? status : "fallback",
        inputSourceId: inputSource.id,
        outputSourceId: activeSource.id,
        ...(attemptedSourceId === undefined ? {} : { attemptedSourceId }),
        snapshot,
        dependencies: [...dependencies.values()],
        stats,
      };
    } finally {
      const release = fetcher.release();
      if (release) await raceAbort(release, signal);
    }
  };

  return {
    parser,
    providerKey: provider.key,
    async compile(input, callOptions = {}) {
      if (disposed) {
        throw new WikitextExpandError("DISPOSED", "The compiler has been disposed.");
      }
      const { signal } = callOptions;
      throwIfAborted(signal);
      const controller = new AbortController();
      const cancel = (): void => controller.abort(signal?.reason);
      activeCompiles.add(controller);
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const result = await compilePage(input, callOptions, controller.signal);
        totals.compiles++;
        return result;
      } finally {
        signal?.removeEventListener("abort", cancel);
        activeCompiles.delete(controller);
      }
    },
    invalidate,
    clearCache() {
      invalidate();
      fetchCache.clear();
      totals.programHits = 0;
      totals.programMisses = 0;
    },
    getStats(): WikitextCompilerStats {
      return {
        compiles: totals.compiles,
        programCacheHits: totals.programHits,
        programCacheMisses: totals.programMisses,
        programCompilations: totals.programCompilations,
        providerRequests: totals.providerRequests,
        batches: totals.batches,
        fetch: fetchCache.stats,
        program: programCache.stats,
      };
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const controller of activeCompiles) controller.abort();
      activeCompiles.clear();
      invalidate();
      fetchCache.clear();
    },
  };
}
