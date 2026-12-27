import type { Element, Root, RootContent } from "hast";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { WikitextHastData } from "./types";
import { FILLER_CLASS } from "./tableLayout";

function isElement(node: RootContent): node is Element {
  return node.type === "element";
}

function isLibraryFiller(node: RootContent): node is Element {
  if (
    node.type !== "element" ||
    node.tagName !== "td" ||
    node.children.length > 0 ||
    node.properties?.dataNodeId !== undefined ||
    node.data !== undefined
  ) {
    return false;
  }
  // 只删除带库专用标记的空补位格；插件修改内容或标记后会保留该单元格。
  const classes: unknown = node.properties?.className;
  return Array.isArray(classes)
    ? classes.length === 1 && classes[0] === FILLER_CLASS
    : typeof classes === "string" && classes.trim() === FILLER_CLASS;
}

function tableRows(table: Element): Element[] {
  const rows: Element[] = [];
  for (const child of table.children) {
    if (!isElement(child)) {
      continue;
    }
    if (child.tagName === "tr") {
      rows.push(child);
    } else if (child.tagName === "tbody") {
      for (const row of child.children) {
        if (isElement(row) && row.tagName === "tr") rows.push(row);
      }
    }
  }
  return rows;
}

/**
 * 在节点数超限时省略语义表格行末由库生成的空补位格。
 *
 * 只删除每行末尾连续的空 `td`，不移动真实单元格，也不处理 HTML 表格或插件
 * 新增的内容，避免改变作者内容或其它表格的布局。
 */
export function omitEmptyTableFillers(root: Root, diagnostics: WikitextDiagnostic[]): boolean {
  let changed = false;
  const visit = (element: Element): void => {
    const meta = (element.data as WikitextHastData | undefined)?.wikitext;
    if (element.tagName === "table" && meta?.type === "table") {
      let tableOmitted = 0;
      for (const row of tableRows(element)) {
        while (row.children.length && isLibraryFiller(row.children.at(-1)!)) {
          row.children.pop();
          tableOmitted++;
        }
      }
      if (tableOmitted > 0) {
        changed = true;
        const location = meta.origin;
        diagnostics.push({
          code: "TABLE_FILLER_BUDGET_EXCEEDED",
          stage: "finalize",
          severity: "warning",
          message: `Omitted ${tableOmitted} empty table filler cells to keep the render HAST within the node budget.`,
          ...(location ? { location } : {}),
        });
      }
    }
    for (const child of element.children) {
      if (isElement(child)) {
        visit(child);
      }
    }
  };

  for (const child of root.children) {
    if (isElement(child)) {
      visit(child);
    }
  }
  return changed;
}
