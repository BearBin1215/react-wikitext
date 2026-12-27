import type { WikitextPreviewCompileOptions } from "../../worker/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WikitextRenderSnapshot } from "../../snapshots/render";
import type { WikitextPreviewOptions, WikitextPreviewResult, WikitextPreviewStatus } from "./types";

interface PreviewState {
  readonly key: string;
  readonly status: WikitextPreviewStatus;
  readonly snapshot?: WikitextRenderSnapshot;
  readonly displayedRevision?: string;
  readonly error?: Error;
}

const DEFAULT_DEBOUNCE = 250;

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * 统一的实时预览调度。
 *
 * 渲染期不调用 executor、不创建 compiler、不启动 provider 请求；全部工作都在
 * effect 中发起。每次执行携带单调递增的请求身份；effect cleanup 会取消旧执行，
 * 即使 executor 忽略取消信号，迟到结果也不会覆盖当前预览状态。
 * @param options 输入、执行器与防抖配置。
 */
export function useWikitextPreview(options: WikitextPreviewOptions): WikitextPreviewResult {
  const {
    input,
    executor,
    debounceMs = DEFAULT_DEBOUNCE,
    initialSnapshot,
    compileOptions,
  } = options;
  const { key, revision, text } = input;
  const [state, setState] = useState<PreviewState>(() =>
    initialSnapshot
      ? { key, status: "ready", snapshot: initialSnapshot, displayedRevision: revision }
      : { key, status: "idle" },
  );
  const [nonce, setNonce] = useState(0);

  const requestIdRef = useRef(0);
  const runNonceRef = useRef(nonce);
  const cancelRef = useRef<(() => void) | null>(null);
  const lastRunKeyRef = useRef<string | undefined>(undefined);

  const requestInput = useMemo(() => ({ key, revision, text }), [key, revision, text]);
  const hasOptions = compileOptions !== undefined;
  const { pageName, retainSyntax, budget } = compileOptions ?? {};
  const hasBudget = budget !== undefined;
  const { maxDepth, maxInvocations, maxExpandedLength, maxTemplates } = budget ?? {};
  // 依赖有效字段，避免宿主重建对象或调整预算字段顺序时重复请求。
  const requestOptions = useMemo<WikitextPreviewCompileOptions | undefined>(
    () =>
      hasOptions
        ? {
            ...(pageName === undefined ? {} : { pageName }),
            ...(retainSyntax === undefined ? {} : { retainSyntax }),
            ...(hasBudget
              ? {
                  budget: {
                    ...(maxDepth === undefined ? {} : { maxDepth }),
                    ...(maxInvocations === undefined ? {} : { maxInvocations }),
                    ...(maxExpandedLength === undefined ? {} : { maxExpandedLength }),
                    ...(maxTemplates === undefined ? {} : { maxTemplates }),
                  },
                }
              : {}),
          }
        : undefined,
    [
      hasOptions,
      pageName,
      retainSyntax,
      hasBudget,
      maxDepth,
      maxInvocations,
      maxExpandedLength,
      maxTemplates,
    ],
  );

  useEffect(() => {
    const keyChanged = lastRunKeyRef.current !== requestInput.key;
    // 切页后即使尚未执行就切回原页，下一次请求也属于首次加载。
    if (keyChanged) lastRunKeyRef.current = undefined;
    const runRequested = runNonceRef.current !== nonce;
    runNonceRef.current = nonce;
    const id = ++requestIdRef.current;
    const controller = new AbortController();
    // effect 创建了可取消的定时任务，此处同步反映任务已排队的状态。
    // oxlint-disable-next-line react/set-state-in-effect
    setState((previous) => ({
      ...(previous.key === requestInput.key ? previous : { key: requestInput.key }),
      status: "scheduled",
    }));

    // 首次输入与页面切换立即执行；同一输入键的后续编辑才防抖。
    const delay = keyChanged || runRequested ? 0 : Math.max(0, debounceMs);
    const timer = setTimeout(() => {
      lastRunKeyRef.current = requestInput.key;
      setState((previous) => ({ ...previous, status: "running" }));
      const execute = async (): Promise<void> => {
        try {
          const snapshot = await executor({
            requestId: String(id),
            input: requestInput,
            ...(requestOptions === undefined ? {} : { options: requestOptions }),
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          setState({
            key: requestInput.key,
            status: "ready",
            snapshot,
            displayedRevision: requestInput.revision,
          });
        } catch (error) {
          if (controller.signal.aborted) return;
          setState((previous) => ({ ...previous, status: "error", error: asError(error) }));
        }
      };
      void execute();
    }, delay);

    const cancelTask = (): void => {
      clearTimeout(timer);
      controller.abort();
    };
    cancelRef.current = cancelTask;
    return () => {
      cancelRef.current = null;
      cancelTask();
    };
  }, [requestInput, requestOptions, executor, debounceMs, nonce]);

  const run = useCallback(() => {
    setNonce((value) => value + 1);
  }, []);

  const cancel = useCallback(() => {
    // 同一事件中的 run() 可能还未触发 effect，撤销尚未执行的更新。
    setNonce(runNonceRef.current);
    cancelRef.current?.();
    setState((previous) => ({ ...previous, status: "idle" }));
  }, []);

  // 首次渲染新页面时，调度 effect 还没有清除上一页的结果。
  const { key: pageKey, ...preview } = state;
  return {
    ...(pageKey === key ? preview : { status: "idle" as const }),
    inputRevision: revision,
    run,
    cancel,
  };
}
