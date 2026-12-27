import type { Root } from "hast";
import { findElements } from "./hast";

const FILLER_CLASS = "wikitext-table__cell--filler";

/** 生成会触发 HAST 节点预算的稀疏语义表格样本。 */
export function sparseTableSource(): string {
  const wide = `| ${Array.from({ length: 100 }, (_, index) => `h${index}`).join(" || ")}`;
  const sparse = Array.from({ length: 10 }, () => "|-\n| y").join("\n");
  const table = `{| class="wikitable"\n|-\n${wide}\n${sparse}\n|}`;
  return Array.from({ length: 45 }, () => table).join("\n\n");
}

export function countFillers(root: Root): number {
  return findElements(root).filter(
    ({ properties }) =>
      Array.isArray(properties.className) && properties.className.includes(FILLER_CLASS),
  ).length;
}
