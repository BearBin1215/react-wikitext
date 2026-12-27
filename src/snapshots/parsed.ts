import type { AST_SCHEMA_VERSION, WikitextRoot } from "../ast/model";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { ResolvedParseLimits } from "../core/limits";
import type { WikitextSourceGraph, WikitextSourceId } from "../core/source/types";
import type { SYNTAX_SCHEMA_VERSION, WikitextSyntaxRoot } from "../syntax/model";

/** 快照公共字段：判别类型、快照身份、活动源码与来源图。 */
export interface WikitextSnapshotBase {
  /** 快照判别类型；恢复与查询据此区分解析快照和渲染快照。 */
  readonly kind: "parsed" | "render";
  /** 快照身份；实时调度不得把旧快照的 node id 直接用于新快照。 */
  readonly id: string;
  /** 活动文本源；`source` 与之一致。 */
  readonly activeSourceId: WikitextSourceId;
  /** 来源图；诊断与 AST origin 都引用这里的范围。 */
  readonly graph: WikitextSourceGraph;
  /** 活动源码文本。 */
  readonly source: string;
  /** 解析或准备阶段收集的诊断。 */
  readonly diagnostics: readonly WikitextDiagnostic[];
}

/** 解析快照的元数据。 */
export interface WikitextParsedMeta {
  /** 语义 AST 的 schema 版本。 */
  readonly astSchemaVersion: typeof AST_SCHEMA_VERSION;
  /** 源码语法树的 schema 版本；未保留语法树时省略。 */
  readonly syntaxSchemaVersion?: typeof SYNTAX_SCHEMA_VERSION;
  /** 解析器适配器名称。 */
  readonly parser: string;
  /** 解析器版本。 */
  readonly parserVersion: string;
  /** 本次解析的页面名；未提供时省略。 */
  readonly pageName?: string;
  /** 源码是否因换行归一化而改变。 */
  readonly sourceNormalized: boolean;
  /** 归一化前的源码长度。 */
  readonly originalLength: number;
  /**
   * 本次解析实际生效的预算；与单次选项、创建时默认值合并后的结果一致。
   * 缓存键需要覆盖这些值时，可以直接读取，不必自行重算合并规则。
   */
  readonly limits: ResolvedParseLimits;
  /** 是否把源码语法树放进了公共快照；源码坐标与查询不依赖它。 */
  readonly retainSyntax: boolean;
}

/** 一次解析的结果；静态解析与展开路径共用同一种快照。 */
export interface WikitextParsedSnapshot extends WikitextSnapshotBase {
  readonly kind: "parsed";
  readonly ast: WikitextRoot;
  readonly syntax?: WikitextSyntaxRoot;
  readonly meta: WikitextParsedMeta;
}

/** 传输时在快照顶层标明结构版本，恢复时先核对版本再校验内容。 */
export interface SerializedWikitextParsedSnapshot extends WikitextParsedSnapshot {
  readonly astSchemaVersion: typeof AST_SCHEMA_VERSION;
  readonly syntaxSchemaVersion?: typeof SYNTAX_SCHEMA_VERSION;
}
