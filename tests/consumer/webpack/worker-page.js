import { runWorkerPreview } from "../worker-preview.mjs";
import { summarize } from "./hast.js";

const worker = new Worker(new URL("../worker.mjs", import.meta.url));
void runWorkerPreview(worker, summarize).then(
  (result) => {
    globalThis.consumerResult = result;
    return undefined;
  },
  (error) => {
    globalThis.consumerResult = { type: "error", message: error.message };
  },
);
