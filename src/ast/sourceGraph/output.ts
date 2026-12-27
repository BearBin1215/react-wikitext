import { sourceGraphOverflow } from "./graph";
import { normalizeSource } from "../source";
import { asciiTrimEndIndex, asciiTrimStartIndex } from "../../shared/whitespace";
import type { WikitextSourceSpan } from "./types";

/**
 * 求值输出的一个片段。
 *
 * `source` 与 `text` 等长时表示可逐字符对应的来源；文本经过函数转换后
 * 不再保留 `source`，产生结果的调用由输出标记关联。
 */
interface WikitextOutputPiece {
  readonly text: string;
  /** 仅在求值期间标识受保护片段。重复读取同一实参须保留相同身份。 */
  readonly rawId?: symbol;
  readonly source?: WikitextSourceSpan;
  readonly invocationId?: string;
}

/** 调用输出在本次输出中的相对范围。 */
export interface WikitextOutputMark {
  readonly invocationId: string;
  readonly start: number;
  readonly end: number;
}

/** 一段求值输出；`marks` 相对于本段输出起点。 */
export interface WikitextOutput {
  readonly length: number;
  readonly pieces: readonly WikitextOutputPiece[];
  readonly marks: readonly WikitextOutputMark[];
  /** 待获取的依赖会触发下一轮求值，保留的调用则按失败策略处理。 */
  readonly unresolved: false | "pending" | "preserved";
}

export const EMPTY_OUTPUT: WikitextOutput = { length: 0, pieces: [], marks: [], unresolved: false };

export function outputText(output: WikitextOutput): string {
  if (!output.length) return "";
  if (output.pieces.length === 1) return output.pieces[0]!.text;
  return output.pieces.map((piece) => piece.text).join("");
}

/** span 与原文字面片段等长。 */
export function literalOutput(
  text: string,
  span: WikitextSourceSpan,
  rawId?: symbol,
): WikitextOutput {
  if (!text) {
    return EMPTY_OUTPUT;
  }
  return {
    length: text.length,
    pieces: [{ text, source: span, rawId }],
    marks: [],
    unresolved: false,
  };
}

/** 生成内容没有逐字符来源，所属调用的标记已经提供完整的粗粒度映射。 */
export function generatedOutput(text: string, rawId?: symbol): WikitextOutput {
  if (!text) return EMPTY_OUTPUT;
  // 函数（如 #urldecode）可以生成 CR。计量前在片段内归一，不能吞掉下一片段的 LF。
  const value = text.includes("\r") ? normalizeSource(text, text.length).source : text;
  return { length: value.length, pieces: [{ text: value, rawId }], marks: [], unresolved: false };
}

/** 在同源且相邻时合并片段，避免片段数量随纯文本膨胀。 */
function appendPiece(pieces: WikitextOutputPiece[], piece: WikitextOutputPiece): void {
  const previous = pieces[pieces.length - 1];
  if (!previous || piece.rawId || previous.rawId || previous.invocationId !== piece.invocationId) {
    pieces.push(piece);
    return;
  }
  if (!previous.source && !piece.source) {
    pieces[pieces.length - 1] = { ...previous, text: previous.text + piece.text };
    return;
  }
  if (
    previous.source &&
    piece.source &&
    previous.source.sourceId === piece.source.sourceId &&
    previous.source.end === piece.source.start
  ) {
    pieces[pieces.length - 1] = {
      ...previous,
      text: previous.text + piece.text,
      source: { ...previous.source, end: piece.source.end },
    };
    return;
  }
  pieces.push(piece);
}

/** 边求值边拼接，避免重复实参先生成全部子数组，再在最后一刻检查来源图上限。 */
export class OutputBuffer implements WikitextOutput {
  readonly pieces: WikitextOutputPiece[] = [];
  readonly marks: WikitextOutputMark[] = [];
  unresolved: WikitextOutput["unresolved"] = false;
  length = 0;

  constructor(private readonly maxSegments: number) {}

  append(output: WikitextOutput): void {
    // 每个调用出现位置都会生成一个映射，即使输出长度为零也须提前计入。
    const available = this.maxSegments - this.marks.length - output.marks.length;
    if (this.pieces.length > available) throw sourceGraphOverflow("segment", this.maxSegments);
    const offset = this.length;
    for (const piece of output.pieces) {
      appendPiece(this.pieces, piece);
      if (this.pieces.length > available) throw sourceGraphOverflow("segment", this.maxSegments);
    }
    this.length += output.length;
    for (const mark of output.marks) {
      this.marks.push(
        offset ? { ...mark, start: mark.start + offset, end: mark.end + offset } : mark,
      );
    }
    // 同一表达式仍在等待模板时，先完成本轮获取，再判断保留调用的影响。
    if (output.unresolved && this.unresolved !== "pending") this.unresolved = output.unresolved;
  }
}

function slicePiece(piece: WikitextOutputPiece, start: number, end: number): WikitextOutputPiece {
  if (!start && end === piece.text.length) return piece;
  const text = piece.text.slice(start, end);
  const { source } = piece;
  if (!source || source.end - source.start !== piece.text.length) return { ...piece, text };
  return {
    ...piece,
    text,
    source: { ...source, start: source.start + start, end: source.start + end },
  };
}

/** 裁剪参数时同步收缩来源范围。 */
export function trimOutput(output: WikitextOutput): WikitextOutput {
  const { pieces } = output;
  let first = 0;
  let last = pieces.length - 1;
  let start = 0;
  let end = output.length;
  let left = 0;
  let right = 0;
  for (; first <= last; first++) {
    const { text } = pieces[first]!;
    left = asciiTrimStartIndex(text);
    start += left;
    if (left < text.length) break;
  }
  for (; last >= first; last--) {
    const { text } = pieces[last]!;
    right = asciiTrimEndIndex(text);
    end -= text.length - right;
    if (right) break;
  }
  if (start === 0 && end === output.length) return output;
  const length = end - start;
  // 裁剪只影响两端，内部片段已在拼接时合并。
  const kept = pieces.slice(first, last + 1);
  if (kept.length) {
    kept[0] = slicePiece(kept[0]!, left, first === last ? right : kept[0]!.text.length);
    if (first !== last) kept[last - first] = slicePiece(pieces[last]!, 0, right);
  }
  // 空调用即使位于被裁掉的空白中也有出现位置，收束到最近的输出边界。
  const marks: WikitextOutputMark[] = [];
  for (const mark of output.marks) {
    const from = Math.min(length, Math.max(0, mark.start - start));
    const to = Math.min(length, Math.max(0, mark.end - start));
    if (from < to || mark.start === mark.end) marks.push({ ...mark, start: from, end: to });
  }
  return { length, pieces: kept, marks, unresolved: output.unresolved };
}

/** 登记本次调用的完整输出范围，并为尚未归属子调用的片段补上调用标记。 */
export function tagInvocation(
  output: WikitextOutput,
  invocationId: string,
  maxSegments: number,
): WikitextOutput {
  if (output.pieces.length + output.marks.length >= maxSegments) {
    throw sourceGraphOverflow("segment", maxSegments);
  }
  return {
    length: output.length,
    unresolved: output.unresolved,
    marks: [{ invocationId, start: 0, end: output.length }, ...output.marks],
    pieces: output.pieces.map((piece) =>
      piece.invocationId === undefined ? { ...piece, invocationId } : piece,
    ),
  };
}
