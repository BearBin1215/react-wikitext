import type { Element, Root, RootContent } from "hast";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { WikitextHastData } from "./types";

const FILLER_CLASS = "wikitext-table__cell--filler";

function isElement(node: RootContent): node is Element {
  return node.type === "element";
}

function classTokens(element: Element): string[] {
  const value: unknown = element.properties?.className;
  if (typeof value === "string") {
    return value.split(/\s+/u).filter(Boolean);
  }
  return Array.isArray(value) ? value.map(String) : [];
}

function isLibraryFiller(node: RootContent): node is Element {
  if (
    node.type !== "element" ||
    node.tagName !== "td" ||
    node.children.length > 0 ||
    node.properties?.dataNodeId !== undefined ||
    (node as { data?: unknown }).data !== undefined
  ) {
    return false;
  }
  // 只删除带库专用标记的空补位格；插件修改内容或标记后会保留该单元格。
  const classes = classTokens(node);
  return classes.length === 1 && classes[0] === FILLER_CLASS;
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
      rows.push(...child.children.filter(isElement).filter((row) => row.tagName === "tr"));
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
export function omitEmptyTableFillers(root: Root, diagnostics: WikitextDiagnostic[]): void {
  const visit = (element: Element): void => {
    const meta = (element.data as WikitextHastData | undefined)?.wikitext;
    if (element.tagName === "table" && meta?.type === "table") {
      let tableOmitted = 0;
      for (const row of tableRows(element)) {
        let index = row.children.length - 1;
        while (index >= 0) {
          const child = row.children[index]!;
          if (!isLibraryFiller(child)) {
            break;
          }
          index--;
        }
        tableOmitted += row.children.splice(index + 1).length;
      }
      if (tableOmitted > 0) {
        // 插件重排后，节点 ID 只在当前工作树内有效。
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
}
