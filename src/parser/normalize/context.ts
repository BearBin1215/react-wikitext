import type { WikitextDiagnostic } from "../../core/diagnostic";
import type { WikitextNode, WikitextOrigin } from "../../ast/model";
import type { WikitextRange, WikitextSourceId } from "../../core/source/types";
import type { SyntaxRecord } from "../../syntax/model";
import type { PositionIndex } from "../../core/source/position";
import { WikitextParseError } from "../../core/errors";
import type { HtmlBoundaries } from "./html-pairing";
import type { ParagraphFormat } from "./inline";
import type { readLinkTarget } from "./links";
import type { QuoteState } from "./quotes";

export interface LinkContinuation {
  readonly target: ReturnType<typeof readLinkTarget>;
  readonly formatting: ParagraphFormat[];
  quote: QuoteState;
}

/** 块级归一化选项；只有容器需要覆盖默认行为时传入。 */
export interface NormalizeBlockOptions {
  /** 单元格仅首行不分段。表题及行内容器遇块级结构后可恢复分段，表格行间正文始终不分段。 */
  readonly paragraphMode?: "cell" | "caption" | "inline" | "tableInter";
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
  /** 仅在取得参数的可见文字后才能校验的标题，例如文件的 link=。 */
  readonly normalizeTitle?: (value: string) => string | undefined;
  /** 语义节点的 `origin` 所属文本源。 */
  readonly sourceId: WikitextSourceId;
  /** 源码行索引，供列表/块级行扫描共用。 */
  readonly positions: PositionIndex;
  /** 本次构建期间配对的块级 HTML 标签，嵌套容器共用。 */
  readonly htmlBoundaries: HtmlBoundaries;
  /** 块级嵌套深度预算，超过时抛 `SOURCE_TOO_COMPLEX`。 */
  readonly maxDepth: number;
  /** 跨段重建的格式节点数可能随段数和嵌套深度相乘，在构建期间就要检查预算。 */
  readonly countReconstructedFormat: () => void;
  /** 各作用域的首个显式目录标记及包含它的链接标签、文件参数。 */
  readonly explicitTocs: WeakSet<SyntaxRecord>;
  /** 标题内的链接与下一段各自归一化，只传递目标和仍生效的格式。 */
  continuedLinks?: Map<number, LinkContinuation>;
  /** 跨格链接被显式目录切断后，闭括号须在末格按原文输出。 */
  literalLinkEnds?: Set<number>;
  /** 归一化阶段产生的诊断；由解析器工厂收集进快照。 */
  readonly diagnostics: WikitextDiagnostic[];
  /** 把当前容器内的源码节点按块级规则归一化。 */
  readonly buildBlocks: NormalizeBlockBuilder;
}

/** 块级结构、列表和 HTML 容器共用同一个深度上限。 */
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
  | { readonly origin: { readonly syntaxId?: string; readonly range: WikitextRange } };

/** 按语法节点或显式区间生成带文本源身份的来源。 */
export function nodeLocation(
  context: NormalizeContext,
  loc: NodeLocation,
): { readonly origin: WikitextOrigin } {
  const source = "syntax" in loc ? loc.syntax : loc.origin;
  const syntaxId = "id" in source ? source.id : source.syntaxId;
  const [start, end] = source.range;
  return {
    origin: {
      sourceId: context.sourceId,
      start,
      end,
      ...(syntaxId === undefined ? {} : { syntaxId }),
    },
  };
}
