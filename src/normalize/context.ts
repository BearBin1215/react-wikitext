import type {
  WikitextDiagnostic,
  WikitextNode,
  WikitextOrigin,
  WikitextRange,
  SyntaxRecord,
} from "../ast/model";
import type { PositionIndex } from "../ast/position";
import { WikitextParseError } from "../ast/errors";
import type { WikitextSourceId } from "../ast/sourceGraph/types";
import type { HtmlBoundaries } from "./html-pairing";

/** 块级归一化选项；只有容器需要覆盖默认行为时传入。 */
export interface NormalizeBlockOptions {
  /** 单元格仅首行不分段。表题、列表项和脚注遇块级结构后可恢复分段，行间正文始终不分段。 */
  readonly paragraphMode?: "cell" | "caption" | "listItem" | "tableInter";
  /** 禁用行首空格预格式化；`blockquote` 内容使用。 */
  readonly disablePreformatted?: boolean;
  /**
   * 块级结构两侧的散落文字是否包成段落，默认 `true`。
   *
   * MediaWiki 的 `BlockLevelPass` 不包这些文字，随后 HTML 整理阶段只给
   * body/blockquote 下的裸文本补 `<p>`；表格单元格与 `blockquote` 以外的
   * 块级 HTML 容器内保持行内输出。该选项不向嵌套容器继承，每个容器需要自行指定。
   */
  readonly blockGapParagraphs?: boolean;
  /**
   * HTML 容器开、闭标签的源码起点；这些标签所在行不参与普通分段。
   * 未闭合的容器只提供开标签，末尾仍按普通正文处理。
   */
  readonly htmlBoundary?: { readonly open: number; readonly close?: number };
  /** 父 HTML 容器结束的源码起点，供省略结束标签的子元素继承。 */
  readonly htmlClosingBoundary?: number;
  /** 首行从容器内容开始，内容可能位于源码行中间。 */
  readonly lineStartOffset?: number;
}

/** 把一段源码语法节点归一化为块级语义节点；用于容器内的块级回落。 */
export type NormalizeBlockBuilder = (
  nodes: readonly SyntaxRecord[],
  limit: number,
  depth: number,
  options?: NormalizeBlockOptions,
) => WikitextNode[];

/** 归一化上下文；源码行索引、块级深度预算与诊断收集都在这里统一提供。 */
export interface NormalizeContext {
  readonly source: string;
  /** 语义 origin 引用的文本源；归一化阶段写入每个节点的 `origin`。 */
  readonly sourceId: WikitextSourceId;
  /** 源码行索引，供列表/块级行扫描共用。 */
  readonly positions: PositionIndex;
  /** 本次构建期间配对的块级 HTML 标签，嵌套容器共用。 */
  readonly htmlBoundaries: HtmlBoundaries;
  /** 块级嵌套深度预算；超过时抛 `SOURCE_TOO_COMPLEX`，不再静默截断。 */
  readonly maxDepth: number;
  /** 跨段重建的格式节点数可能随段数和嵌套深度相乘，在构建期间就要检查预算。 */
  readonly countReconstructedFormat: () => void;
  /** 首个显式目录标记，其所在行按块级结构处理。 */
  readonly explicitToc: SyntaxRecord | undefined;
  /** 归一化阶段产生的诊断；由解析器工厂收集进快照。 */
  readonly diagnostics: WikitextDiagnostic[];
  /** 把当前容器内的源码节点按块级规则归一化。 */
  readonly buildBlocks: NormalizeBlockBuilder;
}

/** 独立块和直接嵌套的 HTML 容器共用同一个深度上限。 */
export function assertBlockDepth(context: NormalizeContext, depth: number): void {
  if (depth > context.maxDepth) {
    throw new WikitextParseError(
      "SOURCE_TOO_COMPLEX",
      `Block nesting depth exceeds the limit of ${context.maxDepth}.`,
    );
  }
}

type NodeLocation =
  | { readonly syntax: SyntaxRecord }
  | {
      readonly origin:
        | WikitextOrigin
        | { readonly syntaxId?: string; readonly range: WikitextRange };
    };

function offsetOrigin(
  context: NormalizeContext,
  range: WikitextRange,
  syntaxId?: string,
): WikitextOrigin {
  return {
    sourceId: context.sourceId,
    start: range[0],
    end: range[1],
    ...(syntaxId === undefined ? {} : { syntaxId }),
  };
}

/** 按语法节点或显式区间生成带文本源身份的来源。 */
export function nodeLocation(
  context: NormalizeContext,
  loc: NodeLocation,
): { readonly origin: WikitextOrigin } {
  if ("syntax" in loc) {
    return { origin: offsetOrigin(context, loc.syntax.range, loc.syntax.id) };
  }
  const explicit = loc.origin;
  return {
    origin:
      "start" in explicit
        ? { ...explicit }
        : offsetOrigin(context, explicit.range, explicit.syntaxId),
  };
}
