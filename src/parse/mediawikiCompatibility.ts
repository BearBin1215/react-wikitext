import type { WikitextSyntaxNode, WikitextSyntaxRoot } from "../ast/model";
import { createPositionIndex } from "../ast/position";
import { buildSyntaxTree } from "./buildSyntax";
import type { TokenLike } from "./loadParser";

interface ParseLimits {
  readonly maxSyntaxNodes?: number;
  readonly maxDepth?: number;
}

interface CommentTableCandidate {
  readonly start: number;
  readonly comments: readonly WikitextSyntaxNode[];
}

function lineBounds(source: string): Array<readonly [number, number]> {
  const lines: Array<readonly [number, number]> = [];
  for (let start = 0; start < source.length;) {
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    lines.push([start, end]);
    start = end + 1;
  }
  return lines;
}

function visibleLine(
  source: string,
  start: number,
  end: number,
  comments: readonly WikitextSyntaxNode[],
): { text: string; offsets: number[] } {
  const parts: string[] = [];
  const offsets: number[] = [];
  let cursor = start;
  const append = (from: number, to: number): void => {
    parts.push(source.slice(from, to));
    for (let offset = from; offset < to; offset++) offsets.push(offset);
  };
  for (const comment of comments) {
    const [commentStart, commentEnd] = comment.range;
    if (commentEnd <= cursor || commentStart >= end) continue;
    append(cursor, Math.max(cursor, commentStart));
    cursor = Math.min(end, commentEnd);
  }
  append(cursor, end);
  return { text: parts.join(""), offsets };
}

function findCommentTableCandidates(
  comments: readonly WikitextSyntaxNode[],
  tableStarts: ReadonlySet<number>,
  source: string,
): CommentTableCandidate[] {
  if (comments.length === 0 || !source.includes("{|") || !/:.*<!--/u.test(source)) {
    return [];
  }
  const candidates: CommentTableCandidate[] = [];
  let commentIndex = 0;
  for (const [start, end] of lineBounds(source)) {
    while (commentIndex < comments.length && comments[commentIndex]!.range[1] <= start) {
      commentIndex++;
    }
    const lineComments: WikitextSyntaxNode[] = [];
    for (let index = commentIndex; index < comments.length; index++) {
      const comment = comments[index]!;
      if (comment.range[0] >= end) break;
      lineComments.push(comment);
    }
    if (lineComments.length === 0) continue;
    const visible = visibleLine(source, start, end, lineComments);
    const match = /^:+[ \t]*\{\|/u.exec(visible.text);
    if (!match) continue;
    const tableStart = visible.offsets[match[0].lastIndexOf("{|")];
    if (tableStart === undefined) continue;
    const firstMarkerEnd = visible.offsets[visible.text.indexOf(":")]! + 1;
    const hiddenPrefix = lineComments.filter(
      (node) => node.range[0] >= firstMarkerEnd && node.range[1] <= tableStart,
    );
    if (hiddenPrefix.length === 0 || tableStarts.has(tableStart)) continue;
    candidates.push({ start: tableStart, comments: hiddenPrefix });
  }
  return candidates;
}

function makeCommentlessProbe(
  source: string,
  candidates: readonly CommentTableCandidate[],
): { source: string; originalOffsets: number[] } {
  const removals = [...new Set(candidates.flatMap(({ comments }) => comments))].map(
    (node) => node.range,
  );
  let probe = "";
  let cursor = 0;
  const originalOffsets = [0];
  const append = (start: number, end: number): void => {
    for (let offset = start; offset < end; offset++) {
      originalOffsets[probe.length] = offset;
      probe += source[offset]!;
      originalOffsets[probe.length] = offset + 1;
    }
  };
  for (const [start, end] of removals) {
    if (start < cursor) continue;
    append(cursor, start);
    cursor = end;
    originalOffsets[probe.length] = end;
  }
  append(cursor, source.length);
  return { source: probe, originalOffsets };
}

function shiftNode(
  node: WikitextSyntaxNode,
  offset: number,
  positions: ReturnType<typeof createPositionIndex>,
): WikitextSyntaxNode {
  const range: readonly [number, number] = [node.range[0] + offset, node.range[1] + offset];
  return {
    ...node,
    range,
    position: positions.position(range),
    attributes: node.attributes.map((attribute) => ({
      ...attribute,
      range: [attribute.range[0] + offset, attribute.range[1] + offset] as const,
    })),
    children: node.children.map((child) => shiftNode(child, offset, positions)),
  };
}

function textNode(
  range: readonly [number, number],
  source: string,
  positions: ReturnType<typeof createPositionIndex>,
): WikitextSyntaxNode {
  return {
    id: "",
    type: "text",
    range,
    position: positions.position(range),
    props: { data: source.slice(range[0], range[1]) },
    attributes: [],
    children: [],
  };
}

function isIdeographicIndentTable(
  node: WikitextSyntaxNode,
  source: string,
  comments: readonly WikitextSyntaxNode[],
): boolean {
  const lineStart = source.lastIndexOf("\n", node.range[0] - 1) + 1;
  const prefix = source.slice(lineStart, node.range[0]);
  if (!prefix.includes("\u3000")) return false;
  return /^:+[ \t\u3000]*\u3000[ \t\u3000]*$/u.test(
    visibleLine(source, lineStart, node.range[0], comments).text,
  );
}

function unusedProbeMarker(source: string): string | undefined {
  const used = new Set(source);
  for (let code = 0xe000; code <= 0xf8ff; code++) {
    const marker = String.fromCharCode(code);
    if (!used.has(marker)) return marker;
  }
  return undefined;
}

function replaceTextWithTable(
  root: WikitextSyntaxRoot,
  table: WikitextSyntaxNode,
  source: string,
  positions: ReturnType<typeof createPositionIndex>,
): WikitextSyntaxRoot | undefined {
  const [tableStart, tableEnd] = table.range;
  const children: WikitextSyntaxNode[] = [];
  let overlapsText = false;
  for (const node of root.children) {
    const [start, end] = node.range;
    if (end <= tableStart || start >= tableEnd) {
      children.push(node);
      continue;
    }
    if (node.type !== "text" && (start < tableStart || end > tableEnd)) return undefined;
    if (node.type === "text" && node.children.length > 0) return undefined;
    overlapsText ||= node.type === "text";
    if (start < tableStart) children.push(textNode([start, tableStart], source, positions));
    if (end > tableEnd) children.push(textNode([tableEnd, end], source, positions));
  }
  if (!overlapsText) return undefined;
  const insertAt = children.findIndex((node) => node.range[0] > tableStart);
  children.splice(insertAt < 0 ? children.length : insertAt, 0, table);
  return { ...root, children };
}

function nodesInRange(
  nodes: readonly WikitextSyntaxNode[],
  range: readonly [number, number],
  source: string,
  positions: ReturnType<typeof createPositionIndex>,
): WikitextSyntaxNode[] | undefined {
  const [start, end] = range;
  const result: WikitextSyntaxNode[] = [];
  let coveredUntil = start;
  for (const node of nodes) {
    const [nodeStart, nodeEnd] = node.range;
    if (nodeStart === nodeEnd) {
      if (nodeStart >= start && nodeStart < end) result.push(node);
      continue;
    }
    if (nodeEnd <= start || nodeStart >= end) continue;
    const overlapStart = Math.max(start, nodeStart);
    const overlapEnd = Math.min(end, nodeEnd);
    if (overlapStart >= overlapEnd) continue;
    if (node.type === "text" && node.children.length === 0) {
      if (overlapStart !== coveredUntil) return undefined;
      result.push(textNode([overlapStart, overlapEnd], source, positions));
      coveredUntil = overlapEnd;
    } else if (nodeStart >= start && nodeEnd <= end && nodeStart === coveredUntil) {
      result.push(node);
      coveredUntil = nodeEnd;
    } else {
      return undefined;
    }
  }
  return coveredUntil === end && result.length > 0 ? result : undefined;
}

function replaceTableWithNodes(
  root: WikitextSyntaxRoot,
  table: WikitextSyntaxNode,
  replacements: readonly WikitextSyntaxNode[],
): WikitextSyntaxRoot | undefined {
  const index = root.children.indexOf(table);
  if (index < 0 || replacements.length === 0) return undefined;
  const children = [...root.children];
  children.splice(index, 1, ...replacements);
  return { ...root, children };
}

function reindex(root: WikitextSyntaxRoot): WikitextSyntaxRoot {
  const visit = (node: WikitextSyntaxNode, id: string): WikitextSyntaxNode => ({
    ...node,
    id,
    children: node.children.map((child, index) => visit(child, `${id}.${index}`)),
  });
  return visit(root, "0") as WikitextSyntaxRoot;
}

function repairCommentPrefixedTables(
  root: WikitextSyntaxRoot,
  source: string,
  parse: (source: string) => TokenLike,
  limits: ParseLimits,
  candidates: readonly CommentTableCandidate[],
  positions: ReturnType<typeof createPositionIndex>,
): WikitextSyntaxRoot {
  if (candidates.length === 0) return root;
  let probe = makeCommentlessProbe(source, candidates);
  let probeRoot = buildSyntaxTree(parse(probe.source), probe.source, limits);
  const outerStarts = new Set(
    probeRoot.children
      .filter((node) => node.type === "table")
      .map((node) => probe.originalOffsets[node.range[0]]),
  );
  const outerCandidates = candidates.filter(({ start }) => outerStarts.has(start));
  if (outerCandidates.length === 0) return root;
  if (outerCandidates.length !== candidates.length) {
    // 外层表格内仍保留原始注释，使每个移入的表格子树只需整体平移区间。
    probe = makeCommentlessProbe(source, outerCandidates);
    probeRoot = buildSyntaxTree(parse(probe.source), probe.source, limits);
  }
  let result = root;
  const remaining = new Set(outerCandidates.map(({ start }) => start));
  for (const node of probeRoot.children) {
    if (node.type !== "table") continue;
    const originalStart = probe.originalOffsets[node.range[0]];
    if (originalStart === undefined || !remaining.has(originalStart)) continue;
    const table = shiftNode(node, originalStart - node.range[0], positions);
    const repaired = replaceTextWithTable(result, table, source, positions);
    if (!repaired) continue;
    result = repaired;
    remaining.delete(originalStart);
    if (remaining.size === 0) break;
  }
  return result;
}

function repairIdeographicIndentTables(
  root: WikitextSyntaxRoot,
  source: string,
  parse: (source: string) => TokenLike,
  limits: ParseLimits,
  ideographicTables: readonly WikitextSyntaxNode[],
  positions: ReturnType<typeof createPositionIndex>,
): WikitextSyntaxRoot {
  if (ideographicTables.length > 0) {
    const marker = unusedProbeMarker(source);
    if (marker) {
      const characters = source.split("");
      for (const table of ideographicTables) characters[table.range[0]] = marker;
      const probeSource = characters.join("");
      const probeRoot = buildSyntaxTree(parse(probeSource), probeSource, limits);
      for (const table of ideographicTables) {
        const replacements = nodesInRange(probeRoot.children, table.range, source, positions);
        const repaired = replacements && replaceTableWithNodes(root, table, replacements);
        if (!repaired) continue;
        root = repaired;
      }
    }
  }
  return root;
}

/** 按 MediaWiki 规则修正默认解析器的缩进表格标记，保留原文区间。 */
export function alignTableSyntax(
  root: WikitextSyntaxRoot,
  source: string,
  parse: (source: string) => TokenLike,
  limits: ParseLimits,
): WikitextSyntaxRoot {
  const comments: WikitextSyntaxNode[] = [];
  const tableStarts = new Set<number>();
  const ideographicTables: WikitextSyntaxNode[] = [];
  for (const node of root.children) {
    if (node.type === "comment") comments.push(node);
    if (node.type !== "table") continue;
    tableStarts.add(node.range[0]);
    if (isIdeographicIndentTable(node, source, comments)) ideographicTables.push(node);
  }
  const candidates = findCommentTableCandidates(comments, tableStarts, source);
  if (candidates.length === 0 && ideographicTables.length === 0) return root;

  const positions = createPositionIndex(source);
  const commentAligned = repairCommentPrefixedTables(
    root,
    source,
    parse,
    limits,
    candidates,
    positions,
  );
  const result = repairIdeographicIndentTables(
    commentAligned,
    source,
    parse,
    limits,
    ideographicTables,
    positions,
  );
  return result === root ? root : reindex(result);
}
