import type { WikitextRange, WikitextPosition } from "../core/source/types";
import type { WikitextAttribute } from "../core/html";

/** 源码语法树的版本号。 */
export const SYNTAX_SCHEMA_VERSION = 3 as const;

/** 带源码区间的语法属性。 */
export interface WikitextSyntaxAttribute extends WikitextAttribute {
  readonly range: WikitextRange;
}

/** 语法节点保留的标量属性值。 */
export type WikitextPrimitive = string | number | boolean;

/**
 * 源码语法树：保留真实的 token 类型、标量属性与区间。
 * 它属于解析器适配层，只在显式开启 `retainSyntax` 时进入公共快照，
 * 用途是调试语法节点；语义节点的位置、区间与查询不依赖它。
 */
export interface WikitextSyntaxNode {
  /** 节点 id；由适配器生成，在同一棵语法树内唯一。 */
  readonly id: string;
  /** 语法节点类型。 */
  readonly type: string;
  /** 源码区间，按 `[start, end)` 的 UTF-16 offset。 */
  readonly range: WikitextRange;
  /** 区间的行列坐标。 */
  readonly position: WikitextPosition;
  /** token 的标量属性。 */
  readonly props: Readonly<Record<string, WikitextPrimitive>>;
  /** 动态 template-name 或 link-target 的规范名片段。字符串按原值读取，区间内连续空白和下划线合并为一个下划线。 */
  readonly nameParts?: readonly (string | WikitextRange)[];
  /** token 携带的 HTML 属性。 */
  readonly attributes: readonly WikitextSyntaxAttribute[];
  /** 子节点。 */
  readonly children: readonly WikitextSyntaxNode[];
}

/** 正文归一化只读取区间。内置扫描器可省去公开调试树的逐节点行列坐标。 */
export interface SyntaxRecord extends Omit<WikitextSyntaxNode, "position" | "children"> {
  readonly children: readonly SyntaxRecord[];
}

export interface SyntaxRootRecord extends SyntaxRecord {
  readonly type: "root";
}

/** 源码语法树的根节点。 */
export interface WikitextSyntaxRoot extends WikitextSyntaxNode {
  readonly type: "root";
}
