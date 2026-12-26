import { WikitextExpandError } from "../ast/errors";
import type { WikitextLruCache } from "./cache";
import {
  isTemplateMap,
  type WikitextTemplateRequest,
  type WikitextTemplateSnapshot,
  type WikitextTemplateSource,
} from "./provider";

interface TemplateFetchMeta {
  readonly title: string;
  /** 是否由 fetch 缓存命中。 */
  readonly cached: boolean;
}

/** 获取成功时已校验源码；失败时提供明确的原因码。 */
type TemplateFetchResult = TemplateFetchMeta &
  (
    | { readonly ok: true; readonly source: WikitextTemplateSource }
    | {
        readonly ok: false;
        readonly code: "TEMPLATE_RESOLVE_FAILED" | "TEMPLATE_NOT_FOUND";
        readonly cause?: unknown;
      }
  );

/** 共享的未完成获取任务；键包含 provider 来源与版本。 */
interface BatchTask {
  readonly promise: Promise<readonly TemplateFetchResult[]>;
  subscribers: number;
  readonly controller: AbortController;
}

/** 同一编译器的并发编译共享未完成的批次。 */
export type SharedFetchTasks = Map<string, BatchTask>;

function abortError(signal: AbortSignal): WikitextExpandError {
  return new WikitextExpandError("ABORTED", "Template expansion was aborted.", {
    cause: signal.reason,
  });
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw abortError(signal);
  }
}

/** 即使提供方忽略取消信号，也要结束本次等待并处理迟到的拒绝。 */
export function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  cancel?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortError(signal));
      cancel?.();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
        return undefined;
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
        return undefined;
      },
    );
  });
}

export async function releaseSnapshot(snapshot: WikitextTemplateSnapshot): Promise<void> {
  try {
    await snapshot.release?.();
  } catch {
    // 释放失败不应掩盖编译结果或原始错误。
  }
}

/** 有界并发执行器；保持提交顺序稳定。 */
async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) {
        return;
      }
      // 每个 worker 必须等待当前任务结束，才能领取下一个任务并保持并发上限。
      // oxlint-disable-next-line eslint/no-await-in-loop
      results[index] = await run(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** 获取缓存值；`null` 表示明确缺失，与失败区分。 */
type TemplateFetchCache = WikitextLruCache<WikitextTemplateSource | null>;
type RequestFor = (title: string, batchSignal: AbortSignal) => WikitextTemplateRequest;

interface TemplateFetcherOptions {
  readonly snapshot: WikitextTemplateSnapshot;
  /** 编译器重置缓存后，旧请求不能读写当前缓存。 */
  readonly getCache: () => TemplateFetchCache | undefined;
  readonly concurrency: number;
  readonly batchSize: number;
  readonly shared: SharedFetchTasks;
  /** 编译级统计；只记录实际发出的请求。 */
  readonly onRequest: (count: number) => void;
}

/**
 * 模板获取层：批量、去重、受控并发与可取消等待。
 *
 * 基础任务使用独立取消信号，不绑定第一个调用者的 signal；只有最后一个订阅者
 * 退出时才中断基础任务。同一 provider 快照的未完成任务由编译器共享。
 */
export class TemplateFetcher {
  private activeRequests = 0;
  private closed = false;

  constructor(private readonly options: TemplateFetcherOptions) {}

  /** 读取已缓存结果；`undefined` 表示需要获取。 */
  private cachedResult(title: string): TemplateFetchResult | undefined {
    const cached = this.options.getCache()?.get(this.cacheKey(title));
    if (cached === undefined) {
      return undefined;
    }
    return cached === null
      ? { title, ok: false, code: "TEMPLATE_NOT_FOUND", cached: true }
      : { title, ok: true, source: cached, cached: true };
  }

  /**
   * 批量获取确定需求的标题。
   * @param titles 本轮确定需要的标题；重复项会被合并。
   * @param requestFor 生成单个标题的请求上下文。
   * @param signal 本次订阅的取消信号；只影响这个订阅者。
   */
  async fetch(
    titles: readonly string[],
    requestFor: RequestFor,
    signal: AbortSignal,
  ): Promise<Map<string, TemplateFetchResult>> {
    throwIfAborted(signal);
    const results = new Map<string, TemplateFetchResult>();
    const missing: string[] = [];
    for (const title of new Set(titles)) {
      const cached = this.cachedResult(title);
      if (cached) {
        results.set(title, cached);
      } else {
        missing.push(title);
      }
    }
    if (missing.length === 0) {
      return results;
    }

    const batches = this.batchesFor(missing);
    const fetched = await mapPool(batches, this.options.concurrency, async (batch) =>
      this.runBatch(batch, requestFor, signal),
    );
    for (const batch of fetched) {
      for (const result of batch) {
        results.set(result.title, result);
      }
    }
    return results;
  }

  /** 按 `getMany` 能力切分批次；标题顺序稳定，不依赖网络返回顺序。 */
  private batchesFor(titles: readonly string[]): string[][] {
    if (this.options.snapshot.getMany === undefined) {
      return titles.map((title) => [title]);
    }
    const size = this.options.batchSize;
    const batches: string[][] = [];
    for (let index = 0; index < titles.length; index += size) {
      batches.push(titles.slice(index, index + size));
    }
    return batches;
  }

  /** 来源键和版本由宿主提供，可以包含任何分隔符。批次还需保留标题边界。 */
  private cacheKey(titles: string | readonly string[]): string {
    const { key, revision } = this.options.snapshot;
    return JSON.stringify([key, revision, titles]);
  }

  private runBatch(
    batch: readonly string[],
    requestFor: RequestFor,
    signal: AbortSignal,
  ): Promise<readonly TemplateFetchResult[]> {
    throwIfAborted(signal);
    const key = this.cacheKey(batch);
    const { shared } = this.options;
    const existing = shared.get(key);
    if (existing && !existing.controller.signal.aborted) {
      return this.trackSubscription(this.subscribe(existing, signal));
    }
    const controller = new AbortController();
    this.activeRequests++;
    const promise = this.execute(batch, requestFor, controller.signal).finally(() => {
      // 取消后可立即重试，旧批次完成时不能移除同名的新批次。
      if (shared.get(key) === task) shared.delete(key);
      this.activeRequests--;
      if (this.closed && this.activeRequests === 0) void releaseSnapshot(this.options.snapshot);
    });
    const task: BatchTask = { controller, subscribers: 0, promise };
    shared.set(key, task);
    return this.trackSubscription(this.subscribe(task, signal));
  }

  /** 等待共享任务的编译仍可能继续读取后续模板，因此先保留自己的快照。 */
  private trackSubscription<T>(promise: Promise<T>): Promise<T> {
    this.activeRequests++;
    return promise.finally(() => {
      this.activeRequests--;
      if (this.closed && this.activeRequests === 0) void releaseSnapshot(this.options.snapshot);
    });
  }

  private subscribe(task: BatchTask, signal: AbortSignal): Promise<readonly TemplateFetchResult[]> {
    task.subscribers++;
    return raceAbort(task.promise, signal, () => {
      if (--task.subscribers === 0) task.controller.abort(signal.reason);
    });
  }

  private async execute(
    batch: readonly string[],
    requestFor: RequestFor,
    signal: AbortSignal,
  ): Promise<readonly TemplateFetchResult[]> {
    const requests = batch.map((title) => requestFor(title, signal));
    this.options.onRequest(batch.length);
    try {
      if (this.options.snapshot.getMany) {
        const response = await raceAbort(
          Promise.resolve(this.options.snapshot.getMany(batch, requests)),
          signal,
        );
        throwIfAborted(signal);
        return this.fromBatch(batch, response);
      }
      // batchesFor 在没有 getMany 时为每个标题单独创建批次。
      const title = batch[0]!;
      const response = await raceAbort(
        Promise.resolve(this.options.snapshot.get(title, requests[0]!)),
        signal,
      );
      throwIfAborted(signal);
      return [this.fromSingle(title, response)];
    } catch (error) {
      if (signal.aborted) {
        throw abortError(signal);
      }
      return batch.map((title) => ({
        title,
        ok: false,
        code: "TEMPLATE_RESOLVE_FAILED",
        cause: error,
        cached: false,
      }));
    }
  }

  private fromBatch(
    batch: readonly string[],
    response:
      | ReadonlyMap<string, WikitextTemplateSource | null>
      | Readonly<Record<string, WikitextTemplateSource | null>>,
  ): readonly TemplateFetchResult[] {
    const lookup = (title: string): WikitextTemplateSource | null | undefined => {
      if (isTemplateMap(response)) {
        return response.get(title);
      }
      const record = response as Readonly<Record<string, WikitextTemplateSource | null>>;
      return Object.prototype.hasOwnProperty.call(record, title) ? record[title] : undefined;
    };
    return batch.map((title) => this.fromSingle(title, lookup(title)));
  }

  private fromSingle(
    title: string,
    response: WikitextTemplateSource | null | undefined,
  ): TemplateFetchResult {
    if (response === null) {
      this.options.getCache()?.set(this.cacheKey(title), null);
      return { title, ok: false, code: "TEMPLATE_NOT_FOUND", cached: false };
    }
    if (
      typeof response !== "object" ||
      typeof response.source !== "string" ||
      (response.revision !== undefined && typeof response.revision !== "string") ||
      (response.title !== undefined && typeof response.title !== "string")
    ) {
      return {
        title,
        ok: false,
        code: "TEMPLATE_RESOLVE_FAILED",
        cached: false,
      };
    }
    const normalized: WikitextTemplateSource = {
      title: typeof response.title === "string" ? response.title : title,
      source: response.source,
      ...(response.revision === undefined ? {} : { revision: response.revision }),
    };
    this.options.getCache()?.set(this.cacheKey(title), normalized);
    return { title, ok: true, source: normalized, cached: false };
  }

  /** 其他编译仍在使用本会话的批次时，由最后完成的批次释放会话。 */
  release(): Promise<void> | void {
    this.closed = true;
    if (this.activeRequests === 0) return releaseSnapshot(this.options.snapshot);
  }
}
