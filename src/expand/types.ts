import type { WikitextCompilation } from "../snapshots/compilation";
import type { WikitextStageSink } from "../core/instrumentation";
import type { WikitextParseOptions, WikitextParser } from "../parser/types";
import type { WikitextCacheStats } from "./cache";
import type { WikitextTemplateProvider } from "./provider";

/** 页面原始输入；`revision` 必须区分编辑版本。 */
export interface WikitextInput {
  /** 页面键；用于身份与诊断，不参与标题解析。 */
  readonly key: string;
  /** 内容版本；相同键的不同内容不能共用版本。 */
  readonly revision: string;
  /** 编辑器提交的原文，保留 CRLF。 */
  readonly text: string;
}

/** 单次编译的展开预算。 */
export interface WikitextCompileBudget {
  /** 求值调用栈深度上限，默认 40，必须是正整数。 */
  readonly maxDepth?: number;
  /** 实际进入求值的调用次数上限，默认 1000，必须是非负安全整数。 */
  readonly maxInvocations?: number;
  /** 展开后源码长度上限；默认取解析预算的 `maxSourceLength`。 */
  readonly maxExpandedLength?: number;
  /** 单次编译按标题去重的模板数量上限，含缺失、失败和缓存命中，默认 5000。 */
  readonly maxTemplates?: number;
}

/** 单次编译选项。 */
export interface WikitextCompileCallOptions {
  /** 页面上下文名；省略时使用输入键。 */
  readonly pageName?: string;
  /** 协作式取消信号；排队与等待会被停止，正在运行的同步 parser 不受影响。 */
  readonly signal?: AbortSignal;
  /**
   * 已定义的可恢复失败如何处理：
   * `preserve` 保留原文并记录诊断（默认），`throw` 直接抛出带来源的错误。
   */
  readonly failureMode?: "preserve" | "throw";
  /** 是否把源码语法树放进快照，默认关闭。 */
  readonly retainSyntax?: boolean;
  /** 解析预算与其他解析选项；`pageName` 由本层提供。 */
  readonly parseOptions?: Omit<WikitextParseOptions, "pageName">;
  /** 单次编译的展开预算；省略时使用编译器默认值。 */
  readonly budget?: WikitextCompileBudget;
}

/** 编译器缓存容量。 */
export interface WikitextCompilerCacheOptions {
  /** 最大缓存条目数，默认 500，必须是正整数。 */
  readonly maxEntries?: number;
  /** 最大缓存字节数，默认 16 MiB，必须是正整数。 */
  readonly maxBytes?: number;
}

/** 获取层配置。 */
export interface WikitextCompilerFetchOptions {
  /** 并发上限，默认 4，必须是正整数。 */
  readonly concurrency?: number;
  /** `getMany` 的批大小，默认 50，必须是正整数。 */
  readonly batchSize?: number;
}

/** 来源图和模板字节超限时整次编译失败。诊断达到上限后停止收集。 */
export interface WikitextCompilerLimitsOptions {
  /** 来源图文本源上限，默认 4096。 */
  readonly maxSources?: number;
  /** 来源图和每个中间输出的片段上限，默认 250000。文本片段与调用出现位置（含零宽）各计一次。 */
  readonly maxSegments?: number;
  /** 调用记录上限，默认 20000。 */
  readonly maxInvocations?: number;
  /** 诊断数量上限，默认 5000。 */
  readonly maxDiagnostics?: number;
  /** 单次编译接纳的模板原文总量，每个 UTF-16 码元计两字节，默认 16 MiB。网络流量由宿主限制。 */
  readonly maxTemplateBytes?: number;
}

/** 创建编译器时的选项；实例配置固定，更换配置需要创建新实例。 */
export interface WikitextCompilerOptions {
  /** 执行语法编译与语义构建的解析器。 */
  readonly parser: WikitextParser;
  /** 模板来源；每次编译打开一个固定版本的快照。 */
  readonly provider: WikitextTemplateProvider;
  /** 模板获取与语法程序的缓存容量。 */
  readonly cache?: WikitextCompilerCacheOptions;
  /** 获取层的并发与批大小。 */
  readonly fetch?: WikitextCompilerFetchOptions;
  /** 来源图与诊断的资源上限。 */
  readonly limits?: WikitextCompilerLimitsOptions;
  /** 可选的阶段计时接收器；省略时不计量。 */
  readonly profile?: WikitextStageSink;
}

/** 编译器累计统计；`clearCache` 会重置缓存计数。 */
export interface WikitextCompilerStats {
  /** 完成的编译次数。 */
  readonly compiles: number;
  /** 模板语法程序的缓存命中次数。 */
  readonly programCacheHits: number;
  /** 模板语法程序的缓存未命中次数。 */
  readonly programCacheMisses: number;
  /** 实际编译模板语法程序的次数。 */
  readonly programCompilations: number;
  /** 发出的 provider 请求数（按标题与批次计）。 */
  readonly providerRequests: number;
  /** 需求批次数量。 */
  readonly batches: number;
  /** 模板获取缓存的统计。 */
  readonly fetch: WikitextCacheStats;
  /** 模板程序缓存的统计。 */
  readonly program: WikitextCacheStats;
}

/** 编译器实例。 */
export interface WikitextCompiler {
  readonly parser: WikitextParser;
  /** provider 身份；用于调试与缓存分组。 */
  readonly providerKey: string;
  /**
   * 编译一份页面输入。
   *
   * 一次编译固定使用同一个 provider 快照；诊断与来源图只保存在返回的
   * `snapshot` 上，外层只描述状态、依赖与统计。
   * 不可恢复错误或 `failureMode: "throw"` 时，返回的 Promise 以
   * `WikitextExpandError` 拒绝；provider 抛出的原生错误原样透传。
   * @param input 页面原始输入与版本。
   * @param options 单次编译选项。
   */
  compile(input: WikitextInput, options?: WikitextCompileCallOptions): Promise<WikitextCompilation>;
  /** 推进缓存代次；旧代次的未完成任务不会在返回后重新填入。 */
  invalidate(): void;
  /** 清空缓存与缓存命中统计，保留编译和请求的累计次数。 */
  clearCache(): void;
  /** 读取累计统计与当前缓存占用。 */
  getStats(): WikitextCompilerStats;
  /** 释放索引、缓存与自有任务；不销毁宿主提供的 provider。 */
  dispose(): Promise<void>;
}
