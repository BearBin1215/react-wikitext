import type { WikitextSourceSpan } from "../core/source/types";
import type { WikitextAttribute } from "../core/html";

/** 语义 AST 的版本号；恢复快照时用来拒绝不兼容的数据。 */
export const AST_SCHEMA_VERSION = 4 as const;

/** 语义节点与源码语法节点的对应关系；生成的节点可以没有 origin。 */
export interface WikitextOrigin extends WikitextSourceSpan {
  readonly syntaxId?: string;
}

/**
 * 语义节点的公共字段；自定义节点可以扩展它并注册到 `WikitextNodeMap`
 * （从 `react-wikitext/ast` 导出）。
 * @example
 * ```ts
 * interface Callout extends WikitextNodeBase<"callout"> {
 *   readonly tone: "info" | "warn";
 * }
 * declare module "react-wikitext/ast" {
 *   interface WikitextNodeMap {
 *     callout: Callout;
 *   }
 * }
 * ```
 */
export interface WikitextNodeBase<TType extends string = string> {
  /** 节点类型名；与 `WikitextNodeMap` 的键对应。 */
  readonly type: TType;
  /** 在一份快照内唯一；不承诺跨编辑稳定。 */
  readonly id: string;
  /**
   * 来源文本源与范围；生成节点不伪造来源。
   *
   * 行列坐标由 `getSourcePosition` 从所属文本源计算，不在节点上另存一份。
   */
  readonly origin?: WikitextOrigin;
  /** 宿主或插件附加的自定义数据。 */
  readonly data?: Readonly<Record<string, unknown>>;
}

interface WikitextParentBase<TType extends string> extends WikitextNodeBase<TType> {
  readonly children: readonly WikitextNode[];
}

/** 语义树根节点，子节点是文档级内容。 */
export type WikitextRoot = WikitextParentBase<"root"> & {
  /** 站点是否按首字母大写规则比较标题。省略时按默认规则处理。 */
  readonly capitalLinks?: boolean;
};

/** 段落。 */
export type WikitextParagraph = WikitextParentBase<"paragraph">;

/** 文本节点。 */
export interface WikitextText extends WikitextNodeBase<"text"> {
  /** 已做一次实体解码的语义文本。 */
  readonly value: string;
}

/** 标题，级别限制在 1 到 6。 */
export interface WikitextHeading extends WikitextParentBase<"heading"> {
  readonly level: 1 | 2 | 3 | 4 | 5 | 6;
}

/** 粗体。 */
export type WikitextStrong = WikitextParentBase<"strong">;

/** 斜体。 */
export type WikitextEmphasis = WikitextParentBase<"emphasis">;

/** 水平线。 */
export type WikitextThematicBreak = WikitextNodeBase<"thematicBreak">;

/** 由空行规则生成的换行；与源码中的 `<br>` 无关。 */
export type WikitextLineBreak = WikitextNodeBase<"lineBreak">;

/**
 * 行首空格产生的预格式化文本块；子节点仍是行内节点，与 MediaWiki 一致。
 * 与源码 `<pre>`（`htmlElement`）或扩展标签 `pre` 区分，换行以生成文本保存。
 */
export type WikitextPreformatted = WikitextParentBase<"preformatted">;

/** 链接类型：内部链接、带方括号的外部链接、裸外部链接。 */
export type WikitextLinkKind = "internal" | "external" | "bareExternal";

/** 依赖站点规则的静态标题。插件改写页名后应丢弃原有比较结果。 */
export interface WikitextSiteTitle {
  /** 与路由字段 page 相同的原始页名。 */
  readonly page: string;
  /** 含规范命名空间的显示标题，不含片段。 */
  readonly name: string;
  /** 有页面上下文时，内链是否按自链接处理。特殊页始终按普通内链处理。 */
  readonly self?: boolean;
}

/** 链接。 */
export interface WikitextLink extends WikitextParentBase<"link"> {
  /** 链接类别，取值见 {@link WikitextLinkKind}。 */
  readonly kind: WikitextLinkKind;
  /** 完整目标；内部链接包含页面与片段，外链即 URL。 */
  readonly target: string;
  /** 内部链接的页面部分。 */
  readonly page?: string;
  /** 内部链接的片段部分（不含 `#`）。 */
  readonly fragment?: string;
  readonly siteTitle?: WikitextSiteTitle;
}

/** 文件参数。 */
export interface WikitextFileParameter {
  /** 参数名，例如 `width`、`right`；说明文字不进入参数列表。 */
  readonly name: string;
  /** 参数值；已做实体解码并去掉首尾空白。 */
  readonly value: string;
  /** 是否以 `键=值` 形式显式书写。 */
  readonly explicit: boolean;
  /** 参数在源码中的来源。 */
  readonly origin?: WikitextOrigin;
}

/** 文件说明文字的来源：没有说明、显式键值参数、匿名参数。 */
export type WikitextFileCaptionKind = "none" | "explicit" | "unnamed";

/** 文件（图片）节点。 */
export interface WikitextFile extends WikitextParentBase<"file"> {
  /** 去掉站点文件命名空间前缀的文件名。 */
  readonly name: string;
  /** 非说明文字的结构化参数。 */
  readonly parameters: readonly WikitextFileParameter[];
  /** 生效的 link= 参数若指向站内页，保留规范标题供图片提示使用。 */
  readonly siteTitle?: WikitextSiteTitle;
  /** 说明文字的来源；对应说明子树与参数的划分方式。 */
  readonly captionKind: WikitextFileCaptionKind;
  /** 首个显式目录标记位于未显示的文件选项中。 */
  readonly hiddenToc?: true;
  /** 文件标签上解析出的 HTML 属性。 */
  readonly attributes: readonly WikitextAttribute[];
  /** 独占一行时使用块级展示。 */
  readonly block?: boolean;
}

/** 有序或无序列表。 */
export interface WikitextList extends WikitextParentBase<"list"> {
  readonly ordered: boolean;
}

/** 列表项。 */
export type WikitextListItem = WikitextParentBase<"listItem">;

/** 定义列表。 */
export type WikitextDefinitionList = WikitextParentBase<"definitionList">;

/** 定义列表的术语项。 */
export type WikitextDefinitionTerm = WikitextParentBase<"definitionTerm">;

/** 定义列表的说明项。 */
export type WikitextDefinitionDescription = WikitextParentBase<"definitionDescription">;

/** 表格单元格类型：表头或普通单元格。 */
export type WikitextTableCellKind = "th" | "td";

/** 表格。 */
export interface WikitextTable extends WikitextParentBase<"table"> {
  readonly attributes: readonly WikitextAttribute[];
}

/** 表格标题；保留单元格上的对齐等属性。 */
export interface WikitextTableCaption extends WikitextParentBase<"tableCaption"> {
  readonly attributes: readonly WikitextAttribute[];
}

/** 表格行。 */
export interface WikitextTableRow extends WikitextParentBase<"tableRow"> {
  readonly attributes: readonly WikitextAttribute[];
}

/** 表格单元格。 */
export interface WikitextTableCell extends WikitextParentBase<"tableCell"> {
  readonly kind: WikitextTableCellKind;
  readonly attributes: readonly WikitextAttribute[];
}

/** 模板或解析器函数的参数。 */
export interface WikitextTemplateParameter extends WikitextParentBase<"templateParameter"> {
  /** 参数名；匿名参数使用解析器给出的序号。 */
  readonly name: string;
  /** 是否为匿名参数。 */
  readonly anonymous: boolean;
  /** 同名匿名参数中的序号（从 1 开始）；具名参数没有该字段。 */
  readonly index?: number;
}

/** 模板调用。 */
export interface WikitextTemplate extends WikitextParentBase<"template"> {
  /** 调用的模板名。 */
  readonly name: string;
  /** 规整后的显示名，已去掉命名空间前缀。 */
  readonly displayName: string;
  /** 独占一行时使用块级展示。 */
  readonly block?: boolean;
}

/** 解析器函数调用。 */
export interface WikitextParserFunction extends WikitextParentBase<"parserFunction"> {
  /** 调用的解析器函数名。 */
  readonly name: string;
  /** 独占一行时使用块级展示。 */
  readonly block?: boolean;
}

/** 模板参数引用，例如 `{{{name|default}}}`。 */
export interface WikitextArgument extends WikitextParentBase<"argument"> {
  /** 引用的参数名。 */
  readonly name: string;
}

/** 扩展标签；未专门支持的标签同样保留名称与内部原文，默认展示为源码卡片。 */
export interface WikitextExtension extends WikitextParentBase<"extension"> {
  readonly name: string;
  readonly attributes: readonly WikitextAttribute[];
  readonly selfClosing: boolean;
  readonly block: boolean;
  /** 已解码的内部原文，供占位展示与自定义组件读取。 */
  readonly raw?: string;
}

/** 引用（ref）节点。 */
export interface WikitextReference extends WikitextParentBase<"reference"> {
  /** `<ref>` 的 name 属性；未命名引用省略。 */
  readonly name?: string;
  /** 引用分组；未分组时省略。 */
  readonly group?: string;
  /** `<ref>` 标签上的其他 HTML 属性。 */
  readonly attributes: readonly WikitextAttribute[];
  /** 已解码的扩展标签内部原文，用于安全占位标题。 */
  readonly raw?: string;
}

/** 分类声明。 */
export interface WikitextCategory extends WikitextNodeBase<"category"> {
  readonly target: string;
  readonly sortKey?: string;
  /** 首个显式目录标记位于分类排序键中。 */
  readonly hiddenToc?: true;
}

/** 行为开关，例如双下划线魔术字。 */
export interface WikitextBehaviorSwitch extends WikitextNodeBase<"behaviorSwitch"> {
  readonly name: string;
}

/** 重定向声明。 */
export interface WikitextRedirect extends WikitextNodeBase<"redirect"> {
  readonly target: string;
  readonly page?: string;
  readonly fragment?: string;
  readonly siteTitle?: WikitextSiteTitle;
}

/** 源码中的 HTML 元素。 */
export interface WikitextHtmlElement extends WikitextParentBase<"htmlElement"> {
  readonly tag: string;
  readonly attributes: readonly WikitextAttribute[];
  readonly selfClosing: boolean;
  readonly block: boolean;
  /** 禁止标签的安全占位标记。 */
  readonly blocked?: boolean;
}

/** 代码文本。 */
export interface WikitextCode extends WikitextNodeBase<"code"> {
  readonly value: string;
  readonly language?: string;
}

/** 注释。 */
export interface WikitextComment extends WikitextNodeBase<"comment"> {
  readonly value: string;
}

/** 无法识别或明确降级的节点。 */
export interface WikitextUnknown extends WikitextNodeBase<"unknown"> {
  /** 语法节点类型（或语义分类标识），例如 `html`、`ext`。 */
  readonly parserType: string;
  readonly value: string;
  readonly block: boolean;
  /** 明确的降级原因。 */
  readonly reason?: string;
}

/**
 * 已注册的语义节点类型与对应数据。
 * 可以通过模块扩展追加自定义节点，并在准备阶段用 handlers 注册对应的 HAST 转换。
 */
export interface WikitextNodeMap {
  root: WikitextRoot;
  paragraph: WikitextParagraph;
  text: WikitextText;
  heading: WikitextHeading;
  strong: WikitextStrong;
  emphasis: WikitextEmphasis;
  thematicBreak: WikitextThematicBreak;
  lineBreak: WikitextLineBreak;
  preformatted: WikitextPreformatted;
  link: WikitextLink;
  file: WikitextFile;
  list: WikitextList;
  listItem: WikitextListItem;
  definitionList: WikitextDefinitionList;
  definitionTerm: WikitextDefinitionTerm;
  definitionDescription: WikitextDefinitionDescription;
  table: WikitextTable;
  tableCaption: WikitextTableCaption;
  tableRow: WikitextTableRow;
  tableCell: WikitextTableCell;
  template: WikitextTemplate;
  templateParameter: WikitextTemplateParameter;
  parserFunction: WikitextParserFunction;
  argument: WikitextArgument;
  extension: WikitextExtension;
  reference: WikitextReference;
  category: WikitextCategory;
  behaviorSwitch: WikitextBehaviorSwitch;
  redirect: WikitextRedirect;
  htmlElement: WikitextHtmlElement;
  code: WikitextCode;
  comment: WikitextComment;
  unknown: WikitextUnknown;
}

/** 已注册的语义节点类型名。 */
export type WikitextNodeType = keyof WikitextNodeMap;

/** 任意语义节点。 */
export type WikitextNode = WikitextNodeMap[WikitextNodeType];

/** 带子节点的语义节点。 */
export type WikitextParentNode = Extract<WikitextNode, { children: readonly WikitextNode[] }>;

/** 判断节点是否带有 children 字段。 */
export function isWikitextParentNode(node: WikitextNode): node is WikitextParentNode {
  return Array.isArray((node as { children?: unknown }).children);
}
