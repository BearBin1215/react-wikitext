import type { Point } from "unist";
import type { VFile } from "vfile";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { WikitextParsedSnapshot } from "../snapshots/parsed";
import { createLineIndex, type LineIndex } from "../core/source/position";

type FileMessage = VFile["messages"][number];

/** 消息坐标以快照的活动文本为准。插件可以修改 file.value，无法定位时只保留消息。 */
export function collectDiagnostics(
  file: VFile,
  stage: "wikitext" | "rehype",
  { source, activeSourceId: sourceId }: WikitextParsedSnapshot,
  diagnostics: WikitextDiagnostic[],
): void {
  let lines: LineIndex | undefined;
  function offsetOf(point: Point): number | undefined {
    const { offset, line, column } = point;
    if (offset !== undefined) {
      return Number.isSafeInteger(offset) && offset >= 0 && offset <= source.length
        ? offset
        : undefined;
    }
    if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1)
      return undefined;
    lines ??= createLineIndex(source);
    if (line > lines.lineCount) return undefined;
    const [start, end] = lines.lineRange(line - 1);
    const index = start + column - 1;
    return index <= end ? index : undefined;
  }

  function locationOf(place: FileMessage["place"]): WikitextDiagnostic["location"] {
    if (!place) return undefined;
    const start = offsetOf("start" in place ? place.start : place);
    const end = "end" in place ? offsetOf(place.end) : start;
    return start !== undefined && end !== undefined && start <= end
      ? { sourceId, start, end }
      : undefined;
  }

  for (const message of file.messages) {
    const location = locationOf(message.place);
    diagnostics.push({
      code: message.ruleId ?? message.name ?? "PLUGIN_MESSAGE",
      stage,
      severity: message.fatal ? "error" : "warning",
      message: message.message,
      ...(location ? { location } : {}),
    });
  }
  file.messages = [];
}
