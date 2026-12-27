import type { WikitextSourceId } from "../core/source/types";
import type { WikitextParsedSnapshot } from "./parsed";

/** 编译封装的版本号，覆盖依赖清单与统计字段。 */
export const COMPILATION_SCHEMA_VERSION = 1 as const;

/** 整次编译的完成状态。 */
export type WikitextCompilationStatus = "complete" | "partial" | "fallback";

/** 本次编译实际读取的模板依赖；不收录未选中分支。 */
export interface WikitextCompilationDependency {
  /** 规范化后的模板标题。 */
  readonly title: string;
  /** 内容版本；命中缓存时保留原版本。 */
  readonly revision: string;
  /** 是否取到了模板。 */
  readonly found: boolean;
  /** 是否由缓存命中。 */
  readonly cached: boolean;
}

/** 一次编译的可观测统计；不包含每次编辑的历史记录。 */
export interface WikitextCompilationStats {
  /** 实际发出的 provider 请求数（按标题去重后）。 */
  readonly providerRequests: number;
  /** 需求批次数量。 */
  readonly batches: number;
  /** 模板语法程序的缓存命中次数。 */
  readonly programCacheHits: number;
  /** 模板语法程序的缓存未命中次数。 */
  readonly programCacheMisses: number;
  /** 实际编译模板语法程序的次数。 */
  readonly programCompilations: number;
  /** 参与求值的调用数量。 */
  readonly invocationCount: number;
  /** 来源图片段数量。 */
  readonly segmentCount: number;
  /** 来源图文本源数量。 */
  readonly sourceCount: number;
  /** 端到端耗时（毫秒）。 */
  readonly durationMs: number;
}

/**
 * 编译结果。
 *
 * 诊断与来源图只保存在 `snapshot`；外层只描述状态、源码身份、依赖与统计。
 */
export interface WikitextCompilation {
  /** 编译封装的 schema 版本。 */
  readonly schemaVersion: typeof COMPILATION_SCHEMA_VERSION;
  /** 整次编译的结果状态。 */
  readonly status: WikitextCompilationStatus;
  /** 页面原文源身份。 */
  readonly inputSourceId: WikitextSourceId;
  /** 实际输出对应的文本源；回退时与 `inputSourceId` 的归一化源一致。 */
  readonly outputSourceId: WikitextSourceId;
  /** 尝试展开但失败时的输出源身份；失败诊断指向它。 */
  readonly attemptedSourceId?: WikitextSourceId;
  /** 展开得到的解析快照；诊断与来源图都保存在它上面。 */
  readonly snapshot: WikitextParsedSnapshot;
  /** 本次编译读取的模板依赖清单。 */
  readonly dependencies: readonly WikitextCompilationDependency[];
  /** 本次编译的统计。 */
  readonly stats: WikitextCompilationStats;
}
