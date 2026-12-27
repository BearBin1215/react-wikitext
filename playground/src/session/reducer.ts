import type { AstTreeKind } from "react-wikitext/devtools";
import { resolveSceneOptions, sceneOf, sourceText } from "@pg/catalog";
import type { PlaygroundOptions } from "@pg/state/options";
import { loadSource, type LocationState, type RightPanel } from "./persistence";

interface SessionState extends LocationState {
  readonly source: string;
  /** 编辑器重挂载计数；切源或重置时递增。 */
  readonly editorReset: number;
}

type SessionAction =
  | { readonly type: "selectScene"; readonly sourceId: string }
  | { readonly type: "editSource"; readonly source: string }
  | { readonly type: "resetSource" }
  | { readonly type: "patchOptions"; readonly patch: Partial<PlaygroundOptions> }
  | { readonly type: "resetOptions" }
  | { readonly type: "selectPanel"; readonly panel: RightPanel }
  | { readonly type: "selectNode"; readonly id?: string; readonly treeKind?: AstTreeKind }
  | { readonly type: "switchTree"; readonly treeKind: AstTreeKind };

export function createInitialState(location: LocationState): SessionState {
  return { ...location, source: loadSource(location.sourceId), editorReset: 0 };
}

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case "selectScene": {
      if (action.sourceId === state.sourceId) {
        return state;
      }
      return {
        ...state,
        sourceId: action.sourceId,
        source: loadSource(action.sourceId),
        options: resolveSceneOptions(action.sourceId, state.options),
        selectedId: undefined,
        editorReset: state.editorReset + 1,
      };
    }
    case "editSource":
      return state.source === action.source ? state : { ...state, source: action.source };
    case "resetSource":
      return {
        ...state,
        source: sourceText(sceneOf(state.sourceId)),
        selectedId: undefined,
        editorReset: state.editorReset + 1,
      };
    case "patchOptions": {
      const options = { ...state.options, ...action.patch };
      // 关闭模板展开时一并关闭“模拟最终解析失败”，避免留下无意义的回退开关。
      if (!options.expandTemplates) {
        options.expandFallback = false;
      }
      return { ...state, options };
    }
    case "resetOptions":
      return {
        ...state,
        options: resolveSceneOptions(state.sourceId),
      };
    case "selectPanel":
      return state.panel === action.panel ? state : { ...state, panel: action.panel };
    case "selectNode":
      return {
        ...state,
        treeKind: action.treeKind ?? state.treeKind,
        selectedId: action.id,
      };
    case "switchTree":
      return {
        ...state,
        treeKind: action.treeKind,
        selectedId: undefined,
      };
  }
}
