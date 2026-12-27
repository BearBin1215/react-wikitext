import { RENDER_MAX_HAST_DEPTH, RENDER_MAX_HAST_NODES } from "../core/limits";

const nodeLimit = `Render HAST node count exceeds the limit of ${RENDER_MAX_HAST_NODES}.`;
const depthLimit = `Render HAST depth exceeds the limit of ${RENDER_MAX_HAST_DEPTH}.`;

/** 根节点计入总数，深度从零开始。仅准备阶段可以在节点超限时移除补位格并复查。 */
export function hastBudgetViolation(
  root: unknown,
  reduceNodes?: () => boolean,
): string | undefined {
  let count = 0;
  function visit(node: unknown, depth: number): string | undefined {
    if (++count > RENDER_MAX_HAST_NODES) return nodeLimit;
    if (depth > RENDER_MAX_HAST_DEPTH) return depthLimit;
    const children = (node as { children?: unknown } | null)?.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        const violation = visit(child, depth + 1);
        if (violation) return violation;
      }
    }
    return undefined;
  }
  const violation = visit(root, 0);
  if (count <= RENDER_MAX_HAST_NODES || !reduceNodes?.()) return violation;
  count = 0;
  return visit(root, 0);
}
