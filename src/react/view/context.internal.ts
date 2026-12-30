import { createContext, useContext } from "react";
import type { Components } from "hast-util-to-jsx-runtime";
import type { WikitextViewContextValue } from "./types";

export interface WikitextViewInternalContextValue extends WikitextViewContextValue {
  /** 本次渲染使用的标签桥接表；`WikitextFragment` 复用同一份。 */
  readonly bridgeComponents: Partial<Components>;
}

export const WikitextViewContext = createContext<WikitextViewInternalContextValue | null>(null);

export function useWikitextInternalContext(): WikitextViewInternalContextValue {
  const context = useContext(WikitextViewContext);
  if (!context) {
    throw new Error("Wikitext components must be rendered inside <WikitextView>.");
  }
  return context;
}
