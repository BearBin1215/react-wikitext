import { GCProfiler, type GCProfilerResult } from "node:v8";

/** 仅在独立的基准进程内执行。GC 前后和开始、结束时的堆大小提供观测下界。 */
export async function measureHeap<T>(run: () => T) {
  if (!globalThis.gc) throw new Error("Heap measurement requires --expose-gc");
  const profiler = new GCProfiler();
  globalThis.gc();
  const start = process.memoryUsage().heapUsed;
  let value: Awaited<T>;
  let end: number;
  let profile: GCProfilerResult;
  profiler.start();
  try {
    value = await run();
    end = process.memoryUsage().heapUsed;
  } finally {
    profile = profiler.stop();
  }
  // 保持结果可达。额外的强制回收只用于观察返回后仍存活的堆，不参与分配量估算。
  globalThis.gc();
  const afterGc = process.memoryUsage().heapUsed;
  const { statistics } = profile;
  let peak = Math.max(start, end);
  let reclaimed = 0;
  for (const { beforeGC, afterGC } of statistics) {
    const before = beforeGC.heapStatistics.usedHeapSize;
    const after = afterGC.heapStatistics.usedHeapSize;
    peak = Math.max(peak, before, after);
    reclaimed += Math.max(0, before - after);
  }
  const heap = {
    start,
    end,
    peak,
    afterGc,
    collections: statistics.length,
    reclaimed,
    allocatedEstimate: Math.max(0, end - start + reclaimed),
  };
  return { value, heap };
}
