import type { WikitextRenderSnapshot } from "../../snapshots/render";
import { isSpanShape } from "../../core/source/span";
import { restoreWikitextRenderSnapshot } from "../../hast/serialize";
import { isRecord } from "../../core/guards";
import type { WikitextWorkerLike, WikitextWorkerRequest } from "../../worker/protocol";
import type { WikitextPreviewExecutor, WikitextPreviewRequest } from "./types";

interface Pending {
  readonly resolve: (snapshot: WikitextRenderSnapshot) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

/** 主线程侧的 worker 执行器。 */
export interface WikitextWorkerTransport {
  readonly executor: WikitextPreviewExecutor;
  /** 取消全部等待并终止宿主 worker；重复调用无副作用。 */
  dispose(): void;
}

function abortError(reason: unknown): Error {
  const error = new Error("The preview request was cancelled.");
  error.name = "AbortError";
  if (reason !== undefined) {
    (error as { cause?: unknown }).cause = reason;
  }
  return error;
}

/**
 * 用宿主创建的 Worker 建立预览执行器。
 *
 * 函数、compiler、provider 与 AbortSignal 不通过 `postMessage` 传递；
 * 这里只发送可序列化的输入与选项。
 * @param worker 宿主创建的 Worker 实例。
 */
export function createWikitextWorkerExecutor(worker: WikitextWorkerLike): WikitextWorkerTransport {
  const pending = new Map<string, Pending>();
  let sequence = 0;
  let disposed = false;
  let failure: Error | undefined;

  const take = (id: string): Pending | undefined => {
    const entry = pending.get(id);
    if (entry) {
      pending.delete(id);
      entry.cleanup();
    }
    return entry;
  };

  // 取消与释放必须在本地完成，即使 Worker 已无法接收消息。
  const notify = (message: WikitextWorkerRequest): void => {
    try {
      worker.postMessage(message);
    } catch {
      // 这些通知不需要回复；调用方的 Promise 已在本地结束。
    }
  };

  const listener = (event: { readonly data: unknown }): void => {
    const data = event.data;
    if (
      disposed ||
      failure ||
      !isRecord(data) ||
      typeof data.id !== "string" ||
      (data.type !== "result" && data.type !== "cancelled" && data.type !== "error")
    ) {
      return;
    }
    const entry = take(data.id);
    if (!entry) {
      return;
    }
    if (data.type === "result") {
      try {
        entry.resolve(restoreWikitextRenderSnapshot(data.snapshot));
      } catch (error) {
        entry.reject(error);
      }
      return;
    }
    if (data.type === "cancelled") {
      entry.reject(abortError(undefined));
      return;
    }
    const payload = data.error;
    if (
      !isRecord(payload) ||
      typeof payload.message !== "string" ||
      typeof payload.name !== "string" ||
      (payload.code !== undefined && typeof payload.code !== "string") ||
      (payload.location !== undefined && !isSpanShape(payload.location))
    ) {
      entry.reject(new Error("The worker returned an invalid error response."));
      return;
    }
    const error = Object.assign(new Error(payload.message), {
      name: payload.name,
      ...(payload.code === undefined ? {} : { code: payload.code }),
      ...(payload.location === undefined ? {} : { location: payload.location }),
    });
    entry.reject(error);
  };

  const detach = (): void => {
    worker.removeEventListener?.("message", listener);
    worker.removeEventListener?.("error", onError);
    worker.removeEventListener?.("messageerror", onMessageError);
  };

  const fail = (error: Error): void => {
    if (disposed || failure) return;
    failure = error;
    detach();
    for (const id of pending.keys()) {
      take(id)!.reject(error);
    }
  };
  const onError = (event: { readonly message?: string }): void => {
    fail(new Error(event.message || "The preview worker failed."));
  };
  const onMessageError = (): void => {
    fail(new Error("The preview worker response could not be deserialized."));
  };

  worker.addEventListener("message", listener);
  worker.addEventListener("error", onError);
  worker.addEventListener("messageerror", onMessageError);

  const executor: WikitextPreviewExecutor = (request: WikitextPreviewRequest) => {
    if (disposed) {
      return Promise.reject(new Error("The worker transport has been disposed."));
    }
    if (failure) {
      return Promise.reject(failure);
    }
    // Hook 的 requestId 只在组件实例内唯一；通信编号由 transport 独立分配。
    const id = String(++sequence);
    const signal = request.signal;
    return new Promise<WikitextRenderSnapshot>((resolve, reject) => {
      const onAbort = (): void => {
        const entry = take(id);
        if (entry) {
          entry.reject(abortError(signal?.reason));
          notify({ type: "cancel", id });
        }
      };
      if (signal?.aborted) {
        reject(abortError(signal.reason));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      const cleanup = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };
      pending.set(id, { resolve, reject, cleanup });
      try {
        worker.postMessage({
          type: "compile",
          id,
          input: request.input,
          ...(request.options === undefined ? {} : { options: request.options }),
        } satisfies WikitextWorkerRequest);
      } catch (error) {
        take(id)?.reject(error);
      }
    });
  };

  return {
    executor,
    dispose() {
      if (disposed) return;
      disposed = true;
      detach();
      for (const id of pending.keys()) {
        take(id)!.reject(abortError(undefined));
        notify({ type: "cancel", id });
      }
      notify({ type: "dispose" });
      worker.terminate?.();
    },
  };
}
