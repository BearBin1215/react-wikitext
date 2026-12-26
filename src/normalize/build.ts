import type { WikitextRoot, SyntaxRecord, SyntaxRootRecord } from "../ast/model";
import { nodeLocation, type NormalizeContext } from "./context";
import { normalizeBlocks } from "./blocks";

/** 只用源码中的首个目录标记确定有效行边界。准备阶段按插件处理后的语义树独立定位目录。 */
function firstToc(node: SyntaxRecord): SyntaxRecord | undefined {
  if (
    node.type === "template" ||
    node.type === "magic-word" ||
    node.type === "arg" ||
    node.type === "link-target" ||
    node.type === "ext"
  ) {
    return undefined;
  }
  if (
    node.type === "double-underscore" &&
    typeof node.props.name === "string" &&
    node.props.name.toLowerCase() === "toc"
  ) {
    return node;
  }
  for (const child of node.children) {
    const found = firstToc(child);
    if (found) return found;
  }
  return undefined;
}

/** 将普通源码语法树归一化为强类型 wiki 语义 AST。 */
export function buildSemanticTree(
  syntax: SyntaxRootRecord,
  source: string,
  options: Pick<
    NormalizeContext,
    "sourceId" | "positions" | "maxDepth" | "diagnostics" | "countReconstructedFormat"
  >,
): WikitextRoot {
  const context: NormalizeContext = {
    ...options,
    source,
    htmlBoundaries: new Map(),
    explicitToc: firstToc(syntax),
    buildBlocks: (nodes, limit, depth, blockOptions) =>
      normalizeBlocks(context, nodes, limit, depth, blockOptions),
  };
  const children = normalizeBlocks(context, syntax.children);
  return {
    type: "root",
    ...(syntax.props.capitalLinks === false ? { capitalLinks: false } : {}),
    id: "",
    children,
    ...nodeLocation(context, { syntax }),
  };
}
