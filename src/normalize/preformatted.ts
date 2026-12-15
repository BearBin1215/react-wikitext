import type { WikitextSyntaxNode } from "../ast/model";
import { isBlankAscii } from "../shared/whitespace";
import type { NormalizeContext } from "./context";
import { effectiveLines, type EffectiveLine } from "./lines";

/** 行的首个非空白内容为表格起始；MediaWiki 在预格式化判定前先处理表格。 */
const TABLE_START = /^[ \t]*\{\|/u;

/** 已经进入 `<pre>` 时，空格行延续缩进，注释独占行不增加换行。 */
export function isPreformattedLine(line: EffectiveLine, preOpen: boolean): boolean {
  if (line.commentOnly) return preOpen;
  return (
    line.text.startsWith(" ") &&
    !TABLE_START.test(line.text) &&
    (preOpen || !isBlankAscii(line.text))
  );
}

/** HTML 容器中允许使用缩进预格式化的标签。 */
export function allowsIndentPre(tag: string): boolean {
  return tag === "div" || tag === "center";
}

/** 检查容器内容是否包含缩进预格式化行。 */
export function hasPreformattedLine(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  limit: number,
): boolean {
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!first || !last) {
    return false;
  }
  const end = Math.min(last.range[1], limit);
  const lines = effectiveLines(context, nodes, end);
  for (let offset = first.range[0]; offset < end;) {
    const line = lines.at(offset);
    if (isPreformattedLine(line, false)) return true;
    offset = line.end + 1;
  }
  return false;
}
