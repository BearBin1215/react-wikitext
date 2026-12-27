import { runWorkerPreview } from "../worker-preview.mjs";

const worker = new Worker(new URL("../worker.mjs", import.meta.url));
void runWorkerPreview(worker);
