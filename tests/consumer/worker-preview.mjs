import { createWikitextWorkerExecutor } from "react-wikitext/preview";
import { summarize } from "./pages/hast.mjs";

const request = (key, text, signal) => ({
  requestId: "1",
  input: { key, revision: "1", text },
  options: { pageName: "Consumer worker" },
  signal,
});

/** 在真实 Worker 中验收公开 transport、并发、取消与错误恢复。 */
export async function runWorkerPreview(worker) {
  const transport = createWikitextWorkerExecutor(worker);
  try {
    const controller = new AbortController();
    const cancelled = transport.executor(request("cancelled", "{{Hello}}", controller.signal));
    const previews = Promise.all([
      transport.executor(request("worker", "== Worker ==\n{{Hello|name=Ada}} and [[B|link]].")),
      transport.executor(request("concurrent", "{{Hello|name=Grace}}")),
    ]);
    controller.abort();
    const cancellation = await cancelled.then(
      () => "unexpected result",
      (error) => error.name,
    );
    const [prepared, concurrent] = await previews;
    const failureCode = await transport.executor(request("oversized", "x".repeat(100_001))).then(
      () => "unexpected result",
      (error) => error.code,
    );
    const recovered = await transport.executor(request("recovered", "{{Hello|name=Retry}}"));
    globalThis.consumerResult = {
      type: "result",
      parser: prepared.meta.parser,
      recordCount: prepared.graph.invocations.length,
      ...summarize(prepared.hast),
      concurrentParagraph: summarize(concurrent.hast).paragraph,
      cancellation,
      failureCode,
      recoveredParagraph: summarize(recovered.hast).paragraph,
    };
  } catch (error) {
    globalThis.consumerResult = { type: "error", message: error.message };
  } finally {
    transport.dispose();
  }
}
