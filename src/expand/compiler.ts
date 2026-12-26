import { WikitextExpandError, type WikitextExpandErrorCode } from "../ast/errors";
import { resolveParseLimits, type ResolvedParseLimits } from "../ast/limits";
import { enableQueryCache } from "../ast/nodeIndex";
import { normalizeSource } from "../ast/source";
import {
  AST_SCHEMA_VERSION,
  COMPILATION_SCHEMA_VERSION,
  SYNTAX_SCHEMA_VERSION,
  type WikitextCompilation,
  type WikitextCompilationDependency,
  type WikitextCompilationStats,
  type WikitextCompilationStatus,
  type WikitextDiagnostic,
  type WikitextParsedMeta,
  type WikitextParsedSnapshot,
  type WikitextRoot,
  type WikitextSyntaxRoot,
} from "../ast/model";
import type { WikitextParser, WikitextSyntaxProgram } from "../parse/types";
import {
  DEFAULT_MAX_SEGMENTS,
  createSourceGraphBuilder,
  effectiveSourceId,
  expandedSourceId,
  hashText,
  inputSourceId,
  normalizationSegments,
  normalizedSourceId,
  sourceGraphOverflow,
  templateSourceId,
} from "../ast/sourceGraph/graph";
import { outputLength, outputText } from "../ast/sourceGraph/output";
import type { WikitextSourceSegment, WikitextTextSource } from "../ast/sourceGraph/types";
import { measureAsync, measureSync } from "../instrumentation";
import { createTitleResolver } from "./title";
import { assemble, recordInvocations } from "./assemble";
import {
  assertSyntaxProgram,
  deletedRanges,
  invalid,
  limitsKey,
  positive,
  resolveBudgets,
  syntaxLimits,
} from "./options";
import { WikitextLruCache } from "./cache";
import { Evaluator, type TemplateProgram } from "./evaluate";
import { filterTransclusionSource } from "./include";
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
const DEFAULT_MAX_SOURCES = 4_096;
const DEFAULT_MAX_INVOCATION_RECORDS = 20_000;
const DEFAULT_CACHE_ENTRIES = 500;
const DEFAULT_CACHE_BYTES = 16 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_BATCH_SIZE = 50;
const TITLE_CACHE_ENTRIES = 512;
/** 求值轮次上限：每轮至少解决一层模板嵌套，超过说明需求无法收敛。 */
const MAX_ROUNDS = 256;
/** 近似计入片段对象及其两端的来源范围。 */
const SEGMENT_BYTES = 128;

/** 缓存条目的近似字节数：UTF-16 文本加结构开销。 */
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

interface TemplateProgramEntry extends TemplateProgram {
  readonly sources: readonly WikitextTextSource[];
  readonly segments: readonly WikitextSourceSegment[];
  /** 用于 LRU 字节计量的近似大小。 */
  readonly bytes: number;
}

interface PageProgramEntry {
  readonly program: WikitextSyntaxProgram;
  readonly sources: readonly WikitextTextSource[];
  readonly segments: readonly WikitextSourceSegment[];
  readonly bytes: number;
}

/**
 * 创建可复用的 wikitext 编译器。
 *
 * 实例固定 parser 与 provider；缓存、依赖索引与统计归实例所有。每次 compile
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
  const profile = options.profile;
  const cacheEntries = positive(
    options.cache?.maxEntries,
    "cache.maxEntries",
    DEFAULT_CACHE_ENTRIES,
  );
  const cacheBytes = positive(options.cache?.maxBytes, "cache.maxBytes", DEFAULT_CACHE_BYTES);
  const concurrency = positive(
    options.fetch?.concurrency,
    "fetch.concurrency",
    DEFAULT_CONCURRENCY,
  );
  const batchSize = positive(options.fetch?.batchSize, "fetch.batchSize", DEFAULT_BATCH_SIZE);
  const limitOptions: WikitextCompilerLimitsOptions = options.limits ?? {};
  const maxSources = positive(limitOptions.maxSources, "limits.maxSources", DEFAULT_MAX_SOURCES);
  const maxSegments = positive(
    limitOptions.maxSegments,
    "limits.maxSegments",
    DEFAULT_MAX_SEGMENTS,
  );
  const maxInvocationRecords = positive(
    limitOptions.maxInvocations,
    "limits.maxInvocations",
    DEFAULT_MAX_INVOCATION_RECORDS,
  );
  const maxDiagnostics = positive(
    limitOptions.maxDiagnostics,
    "limits.maxDiagnostics",
    DEFAULT_MAX_DIAGNOSTICS,
  );
  const maxTemplateBytes = positive(
    limitOptions.maxTemplateBytes,
    "limits.maxTemplateBytes",
    DEFAULT_MAX_TEMPLATE_BYTES,
  );

  const pageCache = new WikitextLruCache<PageProgramEntry>(
    cacheEntries,
    cacheBytes,
    (entry) => entry.bytes,
  );
  const programCache = new WikitextLruCache<TemplateProgramEntry>(
    cacheEntries,
    cacheBytes,
    (entry) => entry.bytes,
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

  /** 仅在页面、版本、上下文名和解析预算都相同时复用页面语法程序。 */
  const pageProgram = (
    input: WikitextInput,
    pageName: string,
    limits: ResolvedParseLimits,
  ): PageProgramEntry => {
    const inputId = inputSourceId(input.key, input.revision);
    const normalizedId = normalizedSourceId(input.key, input.revision);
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
    const { source: text, segments } = measureSync("normalize", profile, () => ({
      source: normalizeSource(input.text, limits.maxSourceLength).source,
      segments: normalizationSegments(input.text, inputId, normalizedId, maxSegments),
    }));
    const sources: WikitextTextSource[] = [
      {
        id: inputId,
        key: input.key,
        revision: input.revision,
        role: "input",
        text: input.text,
        title: pageName,
      },
      {
        id: normalizedId,
        key: input.key,
        revision: input.revision,
        role: "normalized",
        text,
        title: pageName,
      },
    ];
    const program = measureSync("page-syntax", profile, () =>
      parser.compile(text, {
        pageName,
        sourceId: normalizedId,
        ...syntaxLimits(limits),
      }),
    );
    assertSyntaxProgram(program);
    const entry: PageProgramEntry = {
      program,
      sources,
      segments,
      bytes: entryBytes(text, 1_024 + segments.length * SEGMENT_BYTES),
    };
    pageCache.set(cacheKey, entry);
    return entry;
  };

  /** 复用同一版本与解析预算下的模板归一化、include 过滤与语法编译结果。 */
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
    const rawId = templateSourceId(snapshot.key, revision, title);
    const sources: WikitextTextSource[] = [
      { id: rawId, key: snapshot.key, revision, role: "template", text: source.source, title },
    ];
    let segments: WikitextSourceSegment[] = [];
    // 语法长度约束过滤后的正文，模板原文由 maxTemplateBytes 限制。
    const normalized = normalizeSource(source.source, source.source.length).source;
    let baseId = rawId;
    if (normalized !== source.source) {
      const normalizedId = `normalized-${rawId}`;
      sources.push({
        id: normalizedId,
        key: snapshot.key,
        revision,
        role: "normalized",
        text: normalized,
        title,
      });
      segments = normalizationSegments(source.source, rawId, normalizedId, maxSegments);
      baseId = normalizedId;
    }

    const filtered = filterTransclusionSource(normalized);
    const kept = [...filtered.kept];
    let effective = filtered.text;
    if (effective.endsWith("\n")) {
      effective = effective.slice(0, -1);
      const last = kept[kept.length - 1];
      if (last && last[1] - last[0] === 1) {
        kept.pop();
      } else if (last) {
        kept[kept.length - 1] = [last[0], last[1] - 1];
      }
    }

    const effectiveId = effectiveSourceId(snapshot.key, revision, title);
    const effectiveSource: WikitextTextSource = {
      id: effectiveId,
      key: snapshot.key,
      revision,
      role: "effective",
      text: effective,
      title,
    };
    sources.push(effectiveSource);
    let offset = 0;
    for (const [start, end] of kept) {
      if (end <= start) {
        continue;
      }
      if (segments.length >= maxSegments) throw sourceGraphOverflow("segment", maxSegments);
      segments.push({
        kind: "copy",
        from: { sourceId: baseId, start, end },
        to: { sourceId: effectiveId, start: offset, end: offset + (end - start) },
        precision: "exact",
      });
      offset += end - start;
    }
    for (const [start, end] of deletedRanges(kept, normalized.length)) {
      if (segments.length >= maxSegments) throw sourceGraphOverflow("segment", maxSegments);
      segments.push({
        kind: "delete",
        from: { sourceId: baseId, start, end },
        precision: "exact",
      });
    }

    const program = parser.compile(effective, {
      pageName: title,
      sourceId: effectiveId,
      ...syntaxLimits(limits),
    });
    assertSyntaxProgram(program);
    totals.programCompilations++;
    const entry: TemplateProgramEntry = {
      title,
      source: effectiveSource,
      syntax: program.syntax,
      sources,
      segments,
      bytes:
        entryBytes(effective, 1_024 + segments.length * SEGMENT_BYTES) +
        entryBytes(source.source, 0),
    };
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
    // 解析工厂的默认值已经并入 resolved；单次展开选项可以覆盖。
    const retainSyntax = callOptions.retainSyntax ?? resolved.retainSyntax;
    const failureMode = callOptions.failureMode ?? "preserve";
    const cycle = generation;
    const builder = createSourceGraphBuilder({
      maxSources,
      maxSegments,
      maxInvocations: maxInvocationRecords,
    });

    const page = pageProgram(input, pageName, limits);
    for (const source of page.sources) {
      builder.addSource(source);
    }
    for (const segment of page.segments) {
      builder.addSegment(segment);
    }
    const normalizedSource = page.sources[1]!;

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
            if (
              error instanceof WikitextExpandError &&
              (error.code === "ABORTED" ||
                error.code === "DISPOSED" ||
                error.code === "SOURCE_GRAPH_TOO_LARGE")
            ) {
              throw error;
            }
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
          for (const source of entry.sources) {
            builder.addSource(source);
          }
          for (const segment of entry.segments) {
            builder.addSegment(segment);
          }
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

      if (outputLength(evaluation.output) > budgets.maxExpandedLength) {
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
          parser.compile(expandedText, {
            pageName,
            sourceId: expandedId,
            ...syntaxLimits(limits),
          }),
        );
        finalSyntax = program.syntax;
        finalAst = measureSync("build", profile, () =>
          parser.build(program, { ...limits, diagnostics: parseDiagnostics }),
        );
        activeSource = expandedSource;
      } catch (error) {
        if (
          error instanceof WikitextExpandError &&
          (error.code === "ABORTED" || error.code === "DISPOSED")
        ) {
          throw error;
        }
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
        inputSourceId: page.sources[0]!.id,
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
