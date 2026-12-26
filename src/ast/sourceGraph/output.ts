import { sourceGraphOverflow } from "./graph";
import { normalizeSource } from "../source";
import { trimEndAscii, trimStartAscii } from "../../shared/whitespace";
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
  readonly pieces: readonly WikitextOutputPiece[];
  readonly marks: readonly WikitextOutputMark[];
  /** 待获取的依赖会触发下一轮求值，保留的调用则按失败策略处理。 */
  readonly unresolved: false | "pending" | "preserved";
}

/** 空输出；共用以减少分配。 */
export const EMPTY_OUTPUT: WikitextOutput = { pieces: [], marks: [], unresolved: false };

/** 输出总长度。 */
export function outputLength(output: WikitextOutput): number {
  let length = 0;
  for (const piece of output.pieces) {
    length += piece.text.length;
  }
  return length;
}

/** 拼接输出文本。 */
export function outputText(output: WikitextOutput): string {
  return output.pieces.map((piece) => piece.text).join("");
}

/**
 * 等长复制片段；`span` 必须指向与 `text` 等长的范围。
 * @param text 片段文本。
 * @param span 来源范围。
 */
export function literalOutput(
  text: string,
  span: WikitextSourceSpan,
  rawId?: symbol,
): WikitextOutput {
  if (!text) {
    return EMPTY_OUTPUT;
  }
  return {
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
  return { pieces: [{ text: value, rawId }], marks: [], unresolved: false };
}

/** 在同源且相邻时合并片段，避免片段数量随纯文本膨胀。 */
function appendPiece(pieces: WikitextOutputPiece[], piece: WikitextOutputPiece): void {
  if (!piece.text) {
    return;
  }
  const previous = pieces[pieces.length - 1];
  if (piece.rawId || previous?.rawId) {
    pieces.push(piece);
    return;
  }
  if (
    previous &&
    previous.invocationId === piece.invocationId &&
    previous.source === undefined &&
    piece.source === undefined
  ) {
    pieces[pieces.length - 1] = { ...previous, text: previous.text + piece.text };
    return;
  }
  if (
    previous &&
    previous.invocationId === piece.invocationId &&
    previous.source !== undefined &&
    piece.source !== undefined &&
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
  private length = 0;

  constructor(private readonly maxSegments: number) {}

  append(output: WikitextOutput): void {
    // 每个调用出现位置都会生成一个映射，即使输出长度为零也须提前计入。
    const available = this.maxSegments - this.marks.length - output.marks.length;
    if (this.pieces.length > available) throw sourceGraphOverflow("segment", this.maxSegments);
    const offset = this.length;
    for (const piece of output.pieces) {
      appendPiece(this.pieces, piece);
      if (this.pieces.length > available) throw sourceGraphOverflow("segment", this.maxSegments);
      this.length += piece.text.length;
    }
    for (const mark of output.marks) {
      this.marks.push(
        offset ? { ...mark, start: mark.start + offset, end: mark.end + offset } : mark,
      );
    }
    // 同一表达式仍在等待模板时，先完成本轮获取，再判断保留调用的影响。
    if (output.unresolved && this.unresolved !== "pending") this.unresolved = output.unresolved;
  }
}

/** 裁剪参数时同步收缩来源范围。 */
export function trimOutput(output: WikitextOutput): WikitextOutput {
  const text = outputText(output);
  const leftTrimmed = trimStartAscii(text);
  const trimmed = trimEndAscii(leftTrimmed);
  if (trimmed === text) return output;
  const start = text.length - leftTrimmed.length;
  const end = start + trimmed.length;
  const pieces: WikitextOutputPiece[] = [];
  let cursor = 0;
  for (const piece of output.pieces) {
    const pieceStart = cursor;
    const pieceEnd = cursor + piece.text.length;
    cursor = pieceEnd;
    const from = Math.max(start, pieceStart);
    const to = Math.min(end, pieceEnd);
    if (to <= from) {
      continue;
    }
    const localStart = from - pieceStart;
    const localEnd = to - pieceStart;
    const slice = piece.text.slice(localStart, localEnd);
    if (piece.source !== undefined && piece.source.end - piece.source.start === piece.text.length) {
      appendPiece(pieces, {
        ...piece,
        text: slice,
        source: {
          ...piece.source,
          start: piece.source.start + localStart,
          end: piece.source.start + localEnd,
        },
      });
    } else {
      appendPiece(pieces, { ...piece, text: slice });
    }
  }
  // 空调用即使位于被裁掉的空白中也有出现位置，收束到最近的输出边界。
  const marks: WikitextOutputMark[] = [];
  for (const mark of output.marks) {
    const from = Math.min(trimmed.length, Math.max(0, mark.start - start));
    const to = Math.min(trimmed.length, Math.max(0, mark.end - start));
    if (from < to || mark.start === mark.end) marks.push({ ...mark, start: from, end: to });
  }
  return { pieces, marks, unresolved: output.unresolved };
}

/** 登记本次调用的完整输出范围，并为尚未归属子调用的片段补上调用标记。 */
export function tagInvocation(
  output: WikitextOutput,
  invocationId: string,
  length: number,
  maxSegments: number,
): WikitextOutput {
  if (output.pieces.length + output.marks.length >= maxSegments) {
    throw sourceGraphOverflow("segment", maxSegments);
  }
  return {
    unresolved: output.unresolved,
    marks: [{ invocationId, start: 0, end: length }, ...output.marks],
    pieces: output.pieces.map((piece) =>
      piece.invocationId === undefined ? { ...piece, invocationId } : piece,
    ),
  };
}
