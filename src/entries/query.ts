export { findNodeById, flattenNodes } from "../ast/nodeIndex";
export {
  findNodeAtOffset,
  getSourceText,
  isNodeType,
  toPlainText,
  type FindNodeAtOffsetOptions,
  type SourceSnapshotLike,
} from "../query/nodes";
export {
  getFileParameters,
  getTemplateParameters,
  type WikitextFileInfo,
  type WikitextParameter,
} from "../query/parameters";
export {
  findRenderedNodes,
  locateRenderedNode,
  type WikitextNodeLocation,
} from "../query/locations";
export {
  findSource,
  findSourceByRole,
  getSourcePosition,
  getSpanText,
  mapSourceSpan,
} from "../core/source/query";
export type {
  WikitextMapOptions,
  WikitextMappingCoverage,
  WikitextMappingMatch,
  WikitextMappingPrecision,
  WikitextMappingResult,
  WikitextSourceGraph,
  WikitextSourceId,
  WikitextSourcePosition,
  WikitextSourceRole,
  WikitextSourceSpan,
  WikitextTextSource,
} from "../core/source/types";
