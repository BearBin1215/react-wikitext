import { runWorkerPreview } from "../worker-preview.mjs";
import { summarize } from "./hast";

const worker = new Worker(new URL("../worker.mjs", import.meta.url), { type: "module" });
void runWorkerPreview(worker, summarize).then(
  (result: unknown) => {
    (globalThis as { consumerResult?: unknown }).consumerResult = result;
    return undefined;
  },
  (error: Error) => {
    (globalThis as { consumerResult?: unknown }).consumerResult = {
      type: "error",
      message: error.message,
    };
  },
);
