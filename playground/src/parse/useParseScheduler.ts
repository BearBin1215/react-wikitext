import { useEffect, useRef, useState } from "react";
import type { ParseErrorInfo, ParsePayload, ParseRequest, ParseResponse } from "./protocol";
import { runParse } from "./runParse";

const PARSE_DEBOUNCE_MS = 250;

type ParseSchedulerInput = Omit<ParseRequest, "id"> & { key: string };

interface ParseSchedulerResult extends Partial<ParsePayload> {
  readonly key: string;
  readonly error?: ParseErrorInfo;
  readonly durationMs: number;
  readonly origin: "worker" | "main";
}

interface ParseSchedulerState {
  readonly result?: ParseSchedulerResult;
  readonly parsing: boolean;
  readonly workerAvailable: boolean;
}

export function useParseScheduler({
  key,
  source,
  configKey,
  pageName,
  maxSourceLength,
  maxNodeCount,
  expandTemplates,
  expandFallback,
}: ParseSchedulerInput): ParseSchedulerState {
  const [state, setState] = useState<ParseSchedulerState>({ parsing: true, workerAvailable: true });
  const workerRef = useRef<Worker | null>(null);
  const requestId = useRef(0);
  const attempted = useRef(new Set<string>());

  useEffect(() => {
    try {
      workerRef.current = new Worker(new URL("./parse.worker.ts", import.meta.url), {
        type: "module",
      });
    } catch {
      workerRef.current = null;
    }
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const request: ParseRequest = {
      id: ++requestId.current,
      source,
      configKey,
      pageName,
      maxSourceLength,
      maxNodeCount,
      expandTemplates,
      expandFallback,
    };
    const worker = workerRef.current;
    let active = true;
    function accept(response: ParseResponse, origin: "worker" | "main") {
      if (!active || response.id !== request.id) return;
      setState((previous) => {
        const result = { key, origin, durationMs: response.durationMs };
        // 输入中间态解析失败时仅保留同一场景的成功文档。
        const last = previous.result?.key === key ? previous.result : undefined;
        return {
          parsing: false,
          workerAvailable: origin === "worker",
          result: response.ok
            ? { ...result, ...response.payload }
            : { ...last, ...result, error: response.error },
        };
      });
    }
    async function parseOnMain() {
      accept(await runParse(request), "main");
    }

    // oxlint-disable-next-line react/set-state-in-effect
    setState((previous) => ({
      parsing: true,
      workerAvailable: !!worker,
      result: previous.result?.key === key ? { ...previous.result, error: undefined } : undefined,
    }));
    const timer = setTimeout(
      () => {
        attempted.current.add(key);
        if (worker) worker.postMessage(request);
        else void parseOnMain();
      },
      attempted.current.has(key) ? PARSE_DEBOUNCE_MS : 0,
    );

    function receive(event: MessageEvent<ParseResponse>) {
      accept(event.data, "worker");
    }
    function fallback() {
      clearTimeout(timer);
      worker?.terminate();
      workerRef.current = null;
      setState((previous) => ({ ...previous, workerAvailable: false }));
      void parseOnMain();
    }
    worker?.addEventListener("message", receive);
    worker?.addEventListener("error", fallback, { once: true });
    return () => {
      active = false;
      clearTimeout(timer);
      worker?.removeEventListener("message", receive);
      worker?.removeEventListener("error", fallback);
    };
  }, [
    key,
    source,
    configKey,
    pageName,
    maxSourceLength,
    maxNodeCount,
    expandTemplates,
    expandFallback,
  ]);

  return state;
}
