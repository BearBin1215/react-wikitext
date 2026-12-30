import type * as Ast from "./model";

/**
 * 已注册的语义节点类型与对应数据。
 * 通过 `react-wikitext/ast-types` 的模块扩展追加自定义节点，
 * 并在准备阶段用 handlers 注册对应的 HAST 转换。
 */
export interface WikitextNodeMap {
  root: Ast.WikitextRoot;
  paragraph: Ast.WikitextParagraph;
  text: Ast.WikitextText;
  heading: Ast.WikitextHeading;
  strong: Ast.WikitextStrong;
  emphasis: Ast.WikitextEmphasis;
  thematicBreak: Ast.WikitextThematicBreak;
  lineBreak: Ast.WikitextLineBreak;
  preformatted: Ast.WikitextPreformatted;
  link: Ast.WikitextLink;
  file: Ast.WikitextFile;
  list: Ast.WikitextList;
  listItem: Ast.WikitextListItem;
  definitionList: Ast.WikitextDefinitionList;
  definitionTerm: Ast.WikitextDefinitionTerm;
  definitionDescription: Ast.WikitextDefinitionDescription;
  table: Ast.WikitextTable;
  tableCaption: Ast.WikitextTableCaption;
  tableRow: Ast.WikitextTableRow;
  tableCell: Ast.WikitextTableCell;
  template: Ast.WikitextTemplate;
  templateParameter: Ast.WikitextTemplateParameter;
  parserFunction: Ast.WikitextParserFunction;
  argument: Ast.WikitextArgument;
  extension: Ast.WikitextExtension;
  reference: Ast.WikitextReference;
  category: Ast.WikitextCategory;
  behaviorSwitch: Ast.WikitextBehaviorSwitch;
  redirect: Ast.WikitextRedirect;
  htmlElement: Ast.WikitextHtmlElement;
  code: Ast.WikitextCode;
  comment: Ast.WikitextComment;
  unknown: Ast.WikitextUnknown;
}
