import {
  isWikitextParentNode,
  type WikitextBehaviorSwitch,
  type WikitextCategory,
  type WikitextNode,
} from "../ast/model";

type Scope = "page" | "poem" | "reference";

export interface TocState {
  page?: WikitextBehaviorSwitch;
  deferred?: WeakSet<WikitextBehaviorSwitch>;
  extension: boolean;
  notoc: boolean;
  forcetoc: boolean;
}

/** 脚注可能被丢弃或延后输出。只登记有效作用域内的开关，在转换选中的正文时生效。 */
export function scanSymbols(root: WikitextNode) {
  const categories: WikitextCategory[] = [];
  const toc: TocState = { extension: false, notoc: false, forcetoc: false };
  const visit = (node: WikitextNode, scope: Scope): void => {
    if (node.type === "template" || node.type === "parserFunction" || node.type === "argument")
      return;
    if (node.type === "category") {
      if (scope !== "reference" && node.target.trim()) categories.push(node);
      return;
    }
    if (node.type === "behaviorSwitch") {
      const name = node.name.toLowerCase();
      if (name === "toc" && scope === "page") toc.page ??= node;
      else if (name === "notoc" && scope !== "reference") toc.notoc = true;
      else if (name === "forcetoc" && scope === "page") toc.forcetoc = true;
      else if (name === "toc" || name === "notoc") (toc.deferred ??= new WeakSet()).add(node);
      return;
    }
    if (!isWikitextParentNode(node)) return;
    if (node.type === "reference") scope = "reference";
    if (node.type === "extension" && node.name === "poem" && scope === "page") scope = "poem";
    for (const child of node.children) {
      if (node.type === "extension" && node.name === "references" && child.type !== "reference")
        continue;
      visit(child, scope);
    }
  };
  visit(root, "page");
  return { categories, toc };
}
