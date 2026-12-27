import { findNodeById, flattenNodes } from "../ast/nodeIndex";
import { createSpanProjector, mapSourceSpan } from "../core/source/query";
import type {
  WikitextMapOptions,
  WikitextMappingPrecision,
  WikitextMappingResult,
  WikitextSourceSpan,
} from "../core/source/types";
import type { WikitextParsedSnapshot } from "../snapshots/parsed";
import type { WikitextRenderSnapshot } from "../snapshots/render";

const DEFAULT_NODE_LIMIT = 128;

/** 渲染节点的定位结果。 */
export interface WikitextNodeLocation {
  readonly nodeId: string;
  readonly span: WikitextSourceSpan;
  readonly precision: WikitextMappingPrecision;
}

/**
 * 把渲染节点定位到目标文本源。
 *
 * 语义节点没有来源时返回空结果；生成节点不伪造精确范围。
 * @param snapshot 解析或渲染快照。
 * @param nodeId 快照内的语义节点 id。
 * @param options 目标源与结果上限。
 */
export function locateRenderedNode(
  snapshot: WikitextParsedSnapshot | WikitextRenderSnapshot,
  nodeId: string,
  options: WikitextMapOptions = {},
): WikitextMappingResult {
  const node = findNodeById(snapshot.ast, nodeId);
  const origin = node?.origin;
  if (!origin) {
    return { matches: [], unmapped: [], coverage: "none", truncated: false };
  }
  return mapSourceSpan(
    snapshot.graph,
    { sourceId: origin.sourceId, start: origin.start, end: origin.end },
    options,
  );
}

/**
 * 查找渲染结果中与目标源码范围相交的语义节点。
 *
 * 结果按源码顺序排列；达到上限时返回 `truncated`，不把未返回的节点当作不存在。
 * @param snapshot 解析或渲染快照。
 * @param span 目标源码范围。
 * @param options 结果上限与是否允许粗粒度匹配。
 */
export function findRenderedNodes(
  snapshot: WikitextParsedSnapshot | WikitextRenderSnapshot,
  span: WikitextSourceSpan,
  options: { readonly limit?: number; readonly includeCoarse?: boolean } = {},
): { readonly nodes: readonly WikitextNodeLocation[]; readonly truncated: boolean } {
  const limit = options.limit ?? DEFAULT_NODE_LIMIT;
  const project = createSpanProjector(snapshot.graph, span, options.includeCoarse ?? true);
  const nodes: WikitextNodeLocation[] = [];
  let truncated = false;
  for (const node of flattenNodes(snapshot.ast)) {
    const origin = node.origin;
    if (!origin) continue;
    let seen: Set<string> | undefined;
    for (const match of project(origin)) {
      // 空范围按插入点处理。同一起点相交，非空范围的终点仍不包含在内。
      if (
        match.to.start !== span.start &&
        (match.to.end <= span.start || match.to.start >= span.end)
      ) {
        continue;
      }
      seen ??= new Set();
      const key = match.to.start + ":" + match.to.end + ":" + match.precision;
      if (seen.has(key)) continue;
      seen.add(key);
      if (nodes.length >= limit) {
        truncated = true;
        break;
      }
      nodes.push({ nodeId: node.id, span: match.to, precision: match.precision });
    }
    if (truncated) {
      break;
    }
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- 产物 target 为 ES2022。
  const ordered = nodes.sort((left, right) => left.span.start - right.span.start);
  return { nodes: ordered, truncated };
}
