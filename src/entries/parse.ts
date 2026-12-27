export { createWikiparser, parseWikitext, type CreateWikiparserOptions } from "../parser/default";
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
export { DEFAULT_MAX_SOURCE_LENGTH } from "../core/source/normalize";
export type { ResolvedParseLimits } from "../core/limits";
export { WikitextError, WikitextParseError, type WikitextErrorCode } from "../core/errors";
export type {
  KnownWikitextDiagnosticCode,
  WikitextDiagnostic,
  WikitextDiagnosticCode,
} from "../core/diagnostic";
export type { WikitextNode } from "../ast/model";
export type { WikitextParsedMeta, WikitextParsedSnapshot } from "../snapshots/parsed";
export type {
  WikitextSyntaxAttribute,
  WikitextSyntaxNode,
  WikitextSyntaxRoot,
} from "../syntax/model";
export { getSourcePosition, getSpanText, mapSourceSpan } from "../core/source/query";
export type { WikitextSourceGraph, WikitextSourceSpan } from "../core/source/types";
