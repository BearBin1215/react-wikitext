import { unified, type PluggableList } from "unified";
import type { VFile } from "vfile";
import type { Root } from "hast";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { WikitextParsedSnapshot } from "../snapshots/parsed";
import type { WikitextRenderSnapshot } from "../snapshots/render";
import type { WikitextRoot } from "../ast/model";
import { measureAsync, measureSync } from "../core/instrumentation";
import { isRecord } from "../core/guards";
import {
  assertPreparableDocument,
  cloneWorkingAst,
  convertWorkingAst,
  createRenderDocument,
  createWikitextFile,
  finishPreparedHast,
  wrapPrepareError,
} from "./stages";
import type { ResolvedPrepareSettings } from "./settings";
import { resolvePrepareSettings } from "./settings";
import type { WikitextPrepareOptions } from "./types";
import { collectDiagnostics } from "./vfile";
import { validateWorkingAst } from "./workingAst";

/** 接受不同 realm 的普通对象和无原型对象，保留类实例的身份。 */
function isOptionsRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** 只复制 unified 合并时会写入的容器，保留未涉及的资源、数组空位和显式 undefined。 */
function copyMergeTarget(value: unknown, update: unknown): unknown {
  let copy: object;
  if (Array.isArray(value) && Array.isArray(update)) {
    copy = value.slice();
  } else if (isOptionsRecord(value) && isOptionsRecord(update)) {
    copy = Object.setPrototypeOf({ ...value }, Object.getPrototypeOf(value));
  } else {
    return value;
  }
  for (const key of Object.keys(update)) {
    if (!Object.hasOwn(copy, key)) continue;
    const child = Reflect.get(copy, key);
    if (child && typeof child === "object") {
      Reflect.set(copy, key, copyMergeTarget(child, Reflect.get(update, key)));
    }
  }
  return copy;
}

/** 同一工厂重复注册时，unified 将后续普通对象合并到第一份。无参数注册保持已有选项。 */
function stagePlugins(
  plugins: readonly unknown[],
  first = new Map<unknown, unknown[]>(),
): PluggableList {
  return plugins.map((entry) => {
    if (isRecord(entry)) {
      const list = entry.plugins;
      return Array.isArray(list)
        ? { plugins: stagePlugins(list, first), settings: entry.settings }
        : entry;
    }
    if (!Array.isArray(entry) || entry.length < 2) return entry;
    const [factory, options] = entry;
    // unified 会直接替换可迭代或带自定义类型标签的顶层选项。
    if (!isOptionsRecord(options) || Symbol.iterator in options || Symbol.toStringTag in options) {
      first.delete(factory);
      return entry;
    }
    const target = first.get(factory);
    if (target) {
      target[1] = copyMergeTarget(target[1], options);
      return entry;
    }
    const tuple = [...entry];
    first.set(factory, tuple);
    return tuple;
  }) as PluggableList;
}

function runPluginsSync<T>(
  tree: T,
  file: VFile,
  plugins: readonly unknown[] | undefined,
  stage: "wikitext" | "rehype",
): T {
  if (!plugins || plugins.length === 0) {
    return tree;
  }
  try {
    const processor = unified();
    processor.use(stagePlugins(plugins));
    return processor.runSync(tree as never, file) as unknown as T;
  } catch (error) {
    return wrapPrepareError(stage, error);
  }
}

async function runPluginsAsync<T>(
  tree: T,
  file: VFile,
  plugins: readonly unknown[] | undefined,
  stage: "wikitext" | "rehype",
): Promise<T> {
  if (!plugins || plugins.length === 0) {
    return tree;
  }
  try {
    const processor = unified();
    processor.use(stagePlugins(plugins));
    return (await processor.run(tree as never, file)) as unknown as T;
  } catch (error) {
    return wrapPrepareError(stage, error);
  }
}

/** 装配最终快照；同步与异步路径共用。 */
function assembleRenderDocument(
  document: WikitextParsedSnapshot,
  processed: WikitextRoot,
  pluginTree: Root,
  settings: ResolvedPrepareSettings,
  converted: ReturnType<typeof convertWorkingAst>,
  diagnostics: WikitextDiagnostic[],
): WikitextRenderSnapshot {
  const finalized = finishPreparedHast(
    pluginTree,
    settings,
    converted.authorizedImages,
    diagnostics,
    converted.toc,
  );
  return createRenderDocument(
    document,
    processed,
    finalized,
    settings,
    converted.authorizedImages,
    diagnostics,
  );
}

function prepareSync(
  document: WikitextParsedSnapshot,
  options: WikitextPrepareOptions,
): WikitextRenderSnapshot {
  const settings = resolvePrepareSettings(options);
  const profile = options.profile;
  const diagnostics: WikitextDiagnostic[] = [];
  const file = createWikitextFile(document);
  try {
    const cloned = measureSync("prepare-clone", profile, () => cloneWorkingAst(document));
    const processed = measureSync("prepare-plugin", profile, () =>
      runPluginsSync(cloned, file, options.wikitextPlugins, "wikitext"),
    );
    collectDiagnostics(file, "wikitext", document, diagnostics);
    validateWorkingAst(processed, document.graph);
    const converted = measureSync("prepare-convert", profile, () =>
      convertWorkingAst(document, processed, settings, diagnostics),
    );
    const pluginTree = measureSync(
      "prepare-rehype",
      profile,
      () => runPluginsSync(converted.hast, file, options.rehypePlugins, "rehype") as Root,
    );
    collectDiagnostics(file, "rehype", document, diagnostics);
    const result = measureSync("prepare-assemble", profile, () =>
      assembleRenderDocument(document, processed, pluginTree, settings, converted, diagnostics),
    );
    file.data.wikitextRenderDocument = result;
    return result;
  } catch (error) {
    return wrapPrepareError("prepare", error);
  }
}

async function prepareAsync(
  document: WikitextParsedSnapshot,
  options: WikitextPrepareOptions,
): Promise<WikitextRenderSnapshot> {
  const settings = resolvePrepareSettings(options);
  const profile = options.profile;
  const diagnostics: WikitextDiagnostic[] = [];
  const file = createWikitextFile(document);
  try {
    const cloned = measureSync("prepare-clone", profile, () => cloneWorkingAst(document));
    const processed = await measureAsync("prepare-plugin", profile, () =>
      runPluginsAsync(cloned, file, options.wikitextPlugins, "wikitext"),
    );
    collectDiagnostics(file, "wikitext", document, diagnostics);
    validateWorkingAst(processed, document.graph);
    const converted = measureSync("prepare-convert", profile, () =>
      convertWorkingAst(document, processed, settings, diagnostics),
    );
    const pluginTree = await measureAsync(
      "prepare-rehype",
      profile,
      async () =>
        (await runPluginsAsync(converted.hast, file, options.rehypePlugins, "rehype")) as Root,
    );
    collectDiagnostics(file, "rehype", document, diagnostics);
    const result = measureSync("prepare-assemble", profile, () =>
      assembleRenderDocument(document, processed, pluginTree, settings, converted, diagnostics),
    );
    file.data.wikitextRenderDocument = result;
    return result;
  } catch (error) {
    return wrapPrepareError("prepare", error);
  }
}

/**
 * 把解析结果转换为 HAST 与渲染快照。
 * 同步执行插件，要求所有插件都支持同步调用。
 * @param document 解析结果。
 * @param options 准备选项。
 * @throws 输入不是解析快照时抛 `WikitextPrepareError`（`INVALID_DOCUMENT`）；
 *   插件或转换失败时抛 `WikitextPrepareError`（`PREPARE_FAILED`，异步插件混入同步路径为
 *   `ASYNC_PLUGIN_IN_SYNC_PATH`）。
 */
export function prepareWikitext(
  document: WikitextParsedSnapshot,
  options: WikitextPrepareOptions = {},
): WikitextRenderSnapshot {
  assertPreparableDocument(document);
  return prepareSync(document, options);
}

/**
 * 异步版本：允许插件返回 Promise。
 * @param document 解析结果。
 * @param options 准备选项。
 * @throws 失败情形与 {@link prepareWikitext} 相同，以 `WikitextPrepareError` 抛出。
 */
export async function prepareWikitextAsync(
  document: WikitextParsedSnapshot,
  options: WikitextPrepareOptions = {},
): Promise<WikitextRenderSnapshot> {
  assertPreparableDocument(document);
  return prepareAsync(document, options);
}
