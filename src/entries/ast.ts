export {
  AST_SCHEMA_VERSION,
  type WikitextArgument,
  type WikitextBehaviorSwitch,
  type WikitextCategory,
  type WikitextCode,
  type WikitextComment,
  type WikitextDefinitionDescription,
  type WikitextDefinitionList,
  type WikitextDefinitionTerm,
  type WikitextEmphasis,
  type WikitextExtension,
  type WikitextFile,
  type WikitextFileCaptionKind,
  type WikitextFileParameter,
  type WikitextHeading,
  type WikitextHtmlElement,
  type WikitextLineBreak,
  type WikitextLink,
  type WikitextLinkKind,
  type WikitextSiteTitle,
  type WikitextList,
  type WikitextListItem,
  type WikitextNode,
  type WikitextNodeBase,
  type WikitextNodeMap,
  type WikitextNodeType,
  type WikitextOrigin,
  type WikitextParagraph,
  type WikitextParentNode,
  type WikitextParserFunction,
  type WikitextPreformatted,
  type WikitextRedirect,
  type WikitextReference,
  type WikitextRoot,
  type WikitextStrong,
  type WikitextTable,
  type WikitextTableCaption,
  type WikitextTableCell,
  type WikitextTableCellKind,
  type WikitextTableRow,
  type WikitextTemplate,
  type WikitextTemplateParameter,
  type WikitextText,
  type WikitextThematicBreak,
  type WikitextUnknown,
} from "../ast/model";
export {
  COMPILATION_SCHEMA_VERSION,
  type WikitextCompilation,
  type WikitextCompilationDependency,
  type WikitextCompilationStats,
  type WikitextCompilationStatus,
} from "../snapshots/compilation";
export {
  RENDER_SCHEMA_VERSION,
  type WikitextHeadingIdStrategy,
  type WikitextHeadingInfo,
  type WikitextRenderMeta,
  type WikitextRenderSnapshot,
} from "../snapshots/render";
export {
  SYNTAX_SCHEMA_VERSION,
  type WikitextPrimitive,
  type WikitextSyntaxAttribute,
  type WikitextSyntaxNode,
  type WikitextSyntaxRoot,
} from "../syntax/model";
export type { WikitextAttribute } from "../core/html";
export type {
  KnownWikitextDiagnosticCode,
  WikitextDiagnostic,
  WikitextDiagnosticCode,
  WikitextDiagnosticSeverity,
  WikitextRelatedLocation,
  WikitextStage,
} from "../core/diagnostic";
export type {
  SerializedWikitextParsedSnapshot,
  WikitextParsedMeta,
  WikitextParsedSnapshot,
  WikitextSnapshotBase,
} from "../snapshots/parsed";
export type { WikitextLabels } from "../snapshots/labels";
export { WikitextError, WikitextParseError, type WikitextErrorCode } from "../core/errors";
export { createWikitextParser } from "../parser/factory";
export type {
  CreateParserOptions,
  WikitextBuildOptions,
  WikitextCompileOptions,
  WikitextParseOptions,
  WikitextParser,
  WikitextParserAdapter,
  WikitextParserContext,
  WikitextParserLimits,
  WikitextResolvedParseOptions,
  WikitextSyntaxProgram,
} from "../parser/types";
export type { ResolvedParseLimits } from "../core/limits";
export {
  DEFAULT_MAX_SOURCE_LENGTH,
  normalizeSource,
  type NormalizedSource,
} from "../core/source/normalize";
export * from "./query";
export { restoreWikitextSnapshot, serializeWikitextSnapshot } from "../snapshots/serializeParsed";
export {
  SOURCE_GRAPH_VERSION,
  type WikitextPoint,
  type WikitextPosition,
  type WikitextRange,
  type WikitextInvocation,
  type WikitextInvocationKind,
  type WikitextInvocationStatus,
  type WikitextSourceSegment,
  type WikitextSourceSegmentKind,
} from "../core/source/types";
export { hashText } from "../core/source/graph";
export { validateSourceGraph } from "../core/source/validate";
