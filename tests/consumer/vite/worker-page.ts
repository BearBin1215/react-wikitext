import { runWorkerPreview } from "../worker-preview.mjs";

const worker = new Worker(new URL("../worker.mjs", import.meta.url), { type: "module" });
void runWorkerPreview(worker);
