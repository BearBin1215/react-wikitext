import {
  isWikitextParentNode,
  type WikitextBehaviorSwitch,
  type WikitextCategory,
  type WikitextFile,
  type WikitextNode,
} from "../ast/model";

interface Scope {
  kind: "page" | "poem" | "reference";
  first?: WikitextBehaviorSwitch | WikitextCategory | WikitextFile;
}

export interface TocState {
  page?: Scope["first"];
  deferred?: WeakSet<WikitextBehaviorSwitch>;
  extension: boolean;
  notoc: boolean;
  forcetoc: boolean;
}

/** 脚注可能被丢弃或延后输出。只登记有效作用域内的开关，在转换选中的正文时生效。 */
export function scanSymbols(root: WikitextNode) {
  const categories: WikitextCategory[] = [];
  const page: Scope = { kind: "page" };
  const toc: TocState = { extension: false, notoc: false, forcetoc: false };
  const visit = (node: WikitextNode, scope: Scope): void => {
    if (node.type === "template" || node.type === "parserFunction" || node.type === "argument")
      return;
    // 分类排序键和文件选项占用目录位置，但不会产生可插入目录的正文节点。
    if ((node.type === "category" || node.type === "file") && node.hiddenToc) scope.first ??= node;
    if (node.type === "category") {
      if (scope.kind !== "reference" && node.target.trim()) categories.push(node);
      return;
    }
    if (node.type === "behaviorSwitch") {
      const name = node.name.toLowerCase();
      if (name === "toc") {
        if (scope.first) return;
        scope.first = node;
        if (scope !== page) (toc.deferred ??= new WeakSet()).add(node);
      } else if (name === "notoc") {
        if (scope.kind === "reference") (toc.deferred ??= new WeakSet()).add(node);
        else toc.notoc = true;
      } else if (name === "forcetoc" && scope === page) toc.forcetoc = true;
      return;
    }
    if (!isWikitextParentNode(node)) return;
    if (node.type === "reference") scope = { kind: "reference" };
    if (node.type === "extension" && node.name === "poem" && scope === page)
      scope = { kind: "poem" };
    for (const child of node.children) {
      if (node.type === "extension" && node.name === "references" && child.type !== "reference")
        continue;
      visit(child, scope);
    }
  };
  visit(root, page);
  toc.page = page.first;
  return { categories, toc };
}
