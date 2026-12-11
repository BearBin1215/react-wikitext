import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WikitextRenderSnapshot } from "../ast/model";
import type {
  WikitextPreviewCompileOptions,
  WikitextPreviewOptions,
  WikitextPreviewResult,
  WikitextPreviewStatus,
} from "./types";

interface PreviewState {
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
 * effect 中发起。请求身份单调递增，effect cleanup、unmount、Strict Mode 重放与
 * 乱序返回都不会提交过期结果。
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
  const [state, setState] = useState<PreviewState>(() =>
    initialSnapshot ? { snapshot: initialSnapshot, displayedRevision: input.revision } : {},
  );
  const [status, setStatus] = useState<WikitextPreviewStatus>(initialSnapshot ? "ready" : "idle");
  const [nonce, setNonce] = useState(0);

  const requestIdRef = useRef(0);
  const runNonceRef = useRef(nonce);
  const controllerRef = useRef<AbortController | null>(null);
  const keyRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);

  const { key, revision, text } = input;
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

  // Strict Mode 会重放 effect：挂载标记必须在 effect 体内重置，不能在 cleanup 里写死。
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const keyChanged = keyRef.current !== requestInput.key;
    const runRequested = runNonceRef.current !== nonce;
    runNonceRef.current = nonce;
    const id = ++requestIdRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    // effect 创建了可取消的定时任务，此处同步反映任务已排队的状态。
    // oxlint-disable-next-line react/set-state-in-effect
    setStatus("scheduled");

    // 首次输入与页面切换立即执行；同一输入键的后续编辑才防抖。
    const delay = keyChanged || runRequested ? 0 : Math.max(0, debounceMs);
    const timer = setTimeout(() => {
      if (requestIdRef.current !== id) {
        return;
      }
      keyRef.current = requestInput.key;
      setStatus("running");
      const execute = async (): Promise<void> => {
        try {
          const snapshot = await executor({
            requestId: String(id),
            input: requestInput,
            ...(requestOptions === undefined ? {} : { options: requestOptions }),
            signal: controller.signal,
          });
          if (!mountedRef.current || requestIdRef.current !== id || controller.signal.aborted) {
            return;
          }
          setState({ snapshot, displayedRevision: requestInput.revision });
          setStatus("ready");
        } catch (error) {
          if (!mountedRef.current || requestIdRef.current !== id || controller.signal.aborted) {
            return;
          }
          setState((previous) => ({ ...previous, error: asError(error) }));
          setStatus("error");
        }
      };
      void execute();
    }, delay);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [requestInput, requestOptions, executor, debounceMs, nonce]);

  const run = useCallback(() => {
    setNonce((value) => value + 1);
  }, []);

  const cancel = useCallback(() => {
    requestIdRef.current++;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setStatus("idle");
  }, []);

  return {
    ...(state.snapshot === undefined ? {} : { snapshot: state.snapshot }),
    status,
    inputRevision: input.revision,
    ...(state.displayedRevision === undefined
      ? {}
      : { displayedRevision: state.displayedRevision }),
    ...(state.error === undefined ? {} : { error: state.error }),
    run,
    cancel,
  };
}
