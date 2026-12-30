import { useMemo } from "react";
import type { ElementContent, Root, RootContent } from "hast";
import { hastNodeId } from "../../snapshots/hast";
import { useWikitextInternalContext } from "./context.internal";
import type { WikitextViewContextValue } from "./types";

/** 读取视图上下文；不在 `<WikitextView>` 内调用时会抛出异常。 */
export function useWikitextContext(): WikitextViewContextValue {
  return useWikitextInternalContext();
}

/** 读取当前快照的渲染文案。 */
export function useWikitextLabels() {
  return useWikitextContext().snapshot.meta.labels;
}

/** 把逻辑 id 与地址映射为当前实例的值。 */
export interface WikitextInstanceIds {
  /** 逻辑 id 转 DOM id。 */
  toDomId(id: string): string;
  /** 文档内地址转当前实例的地址。 */
  toHref(href: string): string;
}

/** 读取当前实例的 id 映射函数；引用保持稳定，避免每次渲染产生新对象。 */
export function useWikitextIds(): WikitextInstanceIds {
  const context = useWikitextContext();
  return useMemo(
    () => ({ toDomId: context.mapId, toHref: context.mapHref }),
    [context.mapId, context.mapHref],
  );
}

/**
 * 建立语义节点 id 到 HAST 节点的索引。
 * @param root 待索引的 HAST 根节点。
 */
export function createHastIndex(root: Root): Map<string, ElementContent> {
  const index = new Map<string, ElementContent>();
  const visit = (node: RootContent): void => {
    if (node.type === "doctype") {
      return;
    }
    const id = hastNodeId(node);
    if (id && !index.has(id)) {
      index.set(id, node);
    }
    // 标题的可渲染片段包含现代 MediaWiki 包装；语义来源仍由内部 hN 提供。
    if (
      node.type === "element" &&
      (node.data as { wikitextHeadingWrapper?: boolean } | undefined)?.wikitextHeadingWrapper ===
        true
    ) {
      const heading = node.children[0];
      const headingId = hastNodeId(heading);
      if (headingId && !index.has(headingId)) {
        index.set(headingId, node);
      }
    }
    if (node.type === "element") {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  for (const child of root.children) {
    visit(child);
  }
  return index;
}
