import type { SyntaxRecord, WikitextPrimitive, WikitextSyntaxAttribute } from "../../syntax/model";
import type { ParserConfig } from "../../site/types";
import type { ScannedTag } from "../../lexical/tags";

/** 在 LF 源码上扫描，所有嵌套调用共享同一份文本和绝对 UTF-16 坐标。 */
export interface Token {
  type: string;
  start: number;
  end: number;
  children: Token[] | PendingRange;
  props: Record<string, WikitextPrimitive>;
  nameParts?: SyntaxRecord["nameParts"];
  attributes: WikitextSyntaxAttribute[];
}

export type ScanMode =
  | "inline"
  | "block"
  | "template"
  | "link"
  | "link-target"
  | "link-target-switches"
  | "cell"
  | "attribute"
  | "pre"
  | "references"
  | "poem";

/** 子区间由遍历器在进入对应节点时扫描，避免递归进入嵌套容器。 */
interface PendingRange {
  start: number;
  end: number;
  mode: ScanMode;
}

/** 显式空字段包含一个零宽文本节点，省略的字段由调用方保留为空子项列表。 */
export function content(start: number, end: number, mode: ScanMode = "inline"): Token["children"] {
  return start === end ? [node("text", start, end, [], { data: "" })] : { start, end, mode };
}

export interface ScanContext {
  readonly source: string;
  readonly config: ParserConfig;
  readonly pageName?: string;
  /** 外表首次定位内表时记录的结束位置，只在本次扫描内复用。 */
  tableEnds?: Map<number, number>;
  braces(start: number): 2 | 3 | undefined;
  /** 与起始标记配对的右边界，包含结束标记。 */
  close(start: number): number | undefined;
  /** 成对标记内首个对标题和表格生效的换行。 */
  lineBreak(start: number): number | undefined;
  /** 复用配对时读取的标签名、属性和正文边界。 */
  tag(start: number): ScannedTag | undefined;
  /** 查找下一个同层分隔符，供逐项消费字段的扫描器使用。 */
  nextSeparator(start: number, end: number, delimiter: string): number | undefined;
  /** 寻找当前层的分隔符，跳过已配对的内部标记。 */
  split(start: number, end: number, delimiter: string): number[];
  /** 按模板预处理规则查找分隔符。 */
  splitTemplate(start: number, end: number, delimiter: string, limit?: number): number[];
  /** 在批量构造字段前检查其必需的最少节点数。 */
  requireNodes(minimum: number): void;
}

export function node(
  type: string,
  start: number,
  end: number,
  children: Token["children"] = [],
  props: Token["props"] = {},
  attributes: WikitextSyntaxAttribute[] = [],
): Token {
  return { type, start, end, children, props, attributes };
}

export function text(source: string, start: number, end: number): Token {
  return node("text", start, end, [], { data: source.slice(start, end) });
}
