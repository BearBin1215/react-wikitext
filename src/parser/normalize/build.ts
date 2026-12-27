import type { WikitextRoot } from "../../ast/model";
import type { SyntaxRootRecord } from "../../syntax/model";
import { nodeLocation, type NormalizeContext } from "./context";
import { normalizeBlocks } from "./blocks";
import { tocChildren } from "./toc";

/** 将普通源码语法树归一化为强类型 wiki 语义 AST。 */
export function buildSemanticTree(
  syntax: SyntaxRootRecord,
  source: string,
  options: Pick<
    NormalizeContext,
    | "sourceId"
    | "positions"
    | "maxDepth"
    | "diagnostics"
    | "countReconstructedFormat"
    | "normalizeTitle"
  >,
): WikitextRoot {
  const context: NormalizeContext = {
    ...options,
    source,
    htmlBoundaries: new Map(),
    explicitTocs: new WeakSet(),
    buildBlocks: (nodes, limit, depth, blockOptions) =>
      normalizeBlocks(context, nodes, limit, depth, blockOptions),
  };
  const children = normalizeBlocks(context, tocChildren(context, syntax));
  return {
    type: "root",
    ...(syntax.props.capitalLinks === false ? { capitalLinks: false } : {}),
    id: "",
    children,
    ...nodeLocation(context, { syntax }),
  };
}
