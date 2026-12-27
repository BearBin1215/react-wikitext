import { serializeParseError } from "./errors";
import { runParse } from "./runParse";
import type { ParseRequest, ParseResponse } from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.addEventListener("message", async (event: MessageEvent<ParseRequest>) => {
  const response = await runParse(event.data);
  try {
    scope.postMessage(response);
  } catch (error) {
    // 即使快照不能结构化克隆，也要把失败通知调度器。
    scope.postMessage({
      id: response.id,
      durationMs: response.durationMs,
      ok: false,
      error: serializeParseError(error),
    } satisfies ParseResponse);
  }
});
