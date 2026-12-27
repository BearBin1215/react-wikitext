import type { WikitextCompilationStatus } from "react-wikitext/expand";
import type { WikitextParsedSnapshot } from "react-wikitext/parse";
import type { ParserConfigKey } from "./configs";

export interface ParseRequest {
  /** 单调递增的请求 id，用于丢弃过期结果。 */
  readonly id: number;
  readonly source: string;
  readonly configKey: ParserConfigKey;
  readonly pageName: string;
  readonly maxSourceLength?: number;
  readonly maxNodeCount?: number;
  readonly expandTemplates: boolean;
  readonly expandFallback: boolean;
}

/** 跨线程传输的错误信息。 */
export interface ParseErrorInfo {
  code?: string;
  name: string;
  message: string;
}

export interface ParsePayload {
  doc: WikitextParsedSnapshot;
  expansion?: WikitextCompilationStatus;
}

export type ParseResponse = { id: number; durationMs: number } & (
  | { ok: true; payload: ParsePayload }
  | { ok: false; error: ParseErrorInfo }
);
