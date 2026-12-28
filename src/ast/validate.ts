import { isRecord } from "../core/guards";
import { WikitextError, WikitextPrepareError } from "../core/errors";
import {
  PREPARE_MAX_DEPTH,
  PREPARE_MAX_SEMANTIC_NODES,
  type ResolvedParseLimits,
} from "../core/limits";
import type { WikitextRoot } from "./model";
import { isSpanShape } from "../core/source/span";
import type { WikitextSourceGraph } from "../core/source/types";
import { fileLinkRequest } from "../core/title";

function fileLinkPage(parameters: unknown): string | undefined {
  if (!Array.isArray(parameters)) return undefined;
  for (let i = parameters.length - 1; i >= 0; i--) {
    const parameter: unknown = parameters[i];
    if (!isRecord(parameter) || parameter.name !== "link") continue;
    const request =
      typeof parameter.value === "string" ? fileLinkRequest(parameter.value) : undefined;
    return request?.kind === "internal" ? request.page : undefined;
  }
  return undefined;
}

const preparedLimits = {
  maxSemanticNodes: PREPARE_MAX_SEMANTIC_NODES,
  maxDepth: PREPARE_MAX_DEPTH,
};

/**
 * 按对象身份检查插件工作树，清除失效标题并重新编号。恢复快照时保留并校验原有 ID。
 * 解析快照按记录的预算校验，工作树和渲染快照共用固定准备预算。
 */
export function validateSemanticTree(
  root: unknown,
  graph: WikitextSourceGraph,
  mode: "working" | "snapshot",
  limits: Pick<ResolvedParseLimits, "maxDepth" | "maxSemanticNodes"> = preparedLimits,
): asserts root is WikitextRoot {
  function invalid(message: string): never {
    if (mode === "working") {
      throw new WikitextPrepareError("PREPARE_FAILED", message, { stage: "wikitext" });
    }
    throw new WikitextError("INVALID_DOCUMENT", message);
  }
  if (!isRecord(root) || root.type !== "root" || !Array.isArray(root.children)) {
    invalid("Expected a semantic root node with children.");
  }
  if (root.capitalLinks !== undefined && typeof root.capitalLinks !== "boolean")
    invalid("Invalid title capitalization rule.");
  const lengths = new Map(graph.sources.map((source) => [source.id, source.text.length]));
  const seen = new Set<unknown>();
  const stack = [{ nodes: [root] as unknown[], index: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.index === frame.nodes.length) {
      stack.pop();
      continue;
    }
    if (seen.size >= limits.maxSemanticNodes) {
      invalid(`Semantic node count exceeds the limit of ${limits.maxSemanticNodes}.`);
    }
    if (stack.length - 1 > limits.maxDepth) {
      invalid(`Semantic nesting depth exceeds the limit of ${limits.maxDepth}.`);
    }
    const node = frame.nodes[frame.index++];
    if (!isRecord(node) || typeof node.type !== "string") invalid("Invalid semantic node.");
    if (
      (node.type === "category" || node.type === "file") &&
      node.hiddenToc !== undefined &&
      node.hiddenToc !== true
    )
      invalid("Invalid hidden TOC marker.");
    if (
      (node.type === "link" || node.type === "redirect" || node.type === "file") &&
      node.siteTitle !== undefined
    ) {
      const site = node.siteTitle;
      if (
        !isRecord(site) ||
        typeof site.page !== "string" ||
        typeof site.name !== "string" ||
        (site.self !== undefined && typeof site.self !== "boolean")
      ) {
        invalid("Invalid site title.");
      }
      if (mode === "working") {
        const page = node.type === "file" ? fileLinkPage(node.parameters) : node.page;
        if (site.page !== page || (node.type === "link" && node.kind !== "internal"))
          delete node.siteTitle;
      }
    }
    if (mode === "snapshot" && typeof node.id !== "string") invalid("Missing semantic node ID.");
    const key = mode === "working" ? node : node.id;
    if (seen.has(key)) {
      invalid(
        mode === "working" ? "Shared or cyclic semantic node." : "Duplicate semantic node ID.",
      );
    }
    seen.add(key);
    const origin = node.origin;
    if (
      origin !== undefined &&
      (!isSpanShape(origin) ||
        origin.end > (lengths.get(origin.sourceId) ?? -1) ||
        ("syntaxId" in origin &&
          origin.syntaxId !== undefined &&
          typeof origin.syntaxId !== "string"))
    )
      invalid("Semantic node origin is invalid.");
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) invalid("Semantic node has invalid children.");
      if (node.children.length) stack.push({ nodes: node.children, index: 0 });
    }
  }
  if (mode === "working") {
    // 查重集合已按先序保存节点。整棵树通过校验后再写入 ID。
    let index = 0;
    for (const node of seen as Set<{ id: string }>) node.id = (index++).toString(36);
  }
}
