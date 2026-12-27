import type { Root as HastRoot } from "hast";
import type { AST_SCHEMA_VERSION, WikitextRoot } from "../ast/model";
import type { WikitextLabels } from "./labels";
import type { WikitextParsedMeta, WikitextSnapshotBase } from "./parsed";

/** 渲染快照的版本号，覆盖 HAST 与渲染元数据。 */
export const RENDER_SCHEMA_VERSION = 5 as const;

/** 标题在文档中的位置与锚点信息。 */
export interface WikitextHeadingInfo {
  /** 对应标题语义节点的 id。 */
  readonly nodeId: string;
  /** 标题级别 1–6。 */
  readonly level: number;
  /** 标题纯文本。 */
  readonly text: string;
  /** 逻辑锚点；具体 DOM id 由视图按实例映射。 */
  readonly id?: string;
}

/** 标题 id 策略：按实例加前缀、按 MediaWiki 裸锚点、或完全不写 id。 */
export type WikitextHeadingIdStrategy = "instance" | "mediawiki" | "none";

/** 准备阶段实际使用的安全策略。 */
export interface WikitextResolvedPolicy {
  /** 是否允许相对链接；默认 `true`。 */
  readonly allowRelativeLinks: boolean;
  /** 是否允许相对图片地址；默认 `false`。 */
  readonly allowRelativeImages: boolean;
  /** 是否允许插件（rehype）插入的图片。 */
  readonly allowPluginImages: boolean;
  /** 是否允许源码 HTML 中的 `<img>`。 */
  readonly allowSourceImages: boolean;
  /** 外链打开方式；null 表示不写 target。 */
  readonly externalLinkTarget: "_blank" | "_self" | null;
  /** 在基础白名单之外额外允许的标签。 */
  readonly extraTags: readonly string[];
  /** 即使出现在白名单中也要移除的标签。 */
  readonly stripTags: readonly string[];
}

/** 渲染快照的元数据。 */
export interface WikitextRenderMeta extends Omit<
  WikitextParsedMeta,
  "syntaxSchemaVersion" | "retainSyntax"
> {
  readonly renderSchemaVersion: typeof RENDER_SCHEMA_VERSION;
  readonly headingIdStrategy: WikitextHeadingIdStrategy;
  readonly policy: WikitextResolvedPolicy;
  readonly labels: WikitextLabels;
  /** resolver 明确授权的图片资源；恢复快照时用于复验。 */
  readonly authorizedImages: readonly string[];
}

/** 准备阶段的结果，可以直接交给视图渲染；继承解析快照的来源图。 */
export interface WikitextRenderSnapshot extends WikitextSnapshotBase {
  readonly kind: "render";
  /** 插件处理后的语义树。 */
  readonly ast: WikitextRoot;
  readonly hast: HastRoot;
  readonly headings: readonly WikitextHeadingInfo[];
  readonly meta: WikitextRenderMeta;
}

/** 传输时在快照顶层标明结构版本，恢复时先核对版本再校验内容。 */
export interface SerializedWikitextRenderSnapshot extends WikitextRenderSnapshot {
  readonly astSchemaVersion: typeof AST_SCHEMA_VERSION;
  readonly renderSchemaVersion: typeof RENDER_SCHEMA_VERSION;
}
