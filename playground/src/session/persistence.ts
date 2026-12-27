import type { AstTreeKind } from "react-wikitext/devtools";
import { resolveSceneOptions, sceneOf, sourceText } from "@pg/catalog";
import { readOptions, writeOptions, type PlaygroundOptions } from "@pg/state/options";

export const RIGHT_PANELS = [
  { id: "preview", label: "预览" },
  { id: "api", label: "API" },
  { id: "diagnostics", label: "诊断" },
  { id: "repro", label: "复现" },
] as const;

export type RightPanel = (typeof RIGHT_PANELS)[number]["id"];

const DRAFT_PREFIX = "react-wikitext:playground:draft:";

export interface LocationState {
  readonly sourceId: string;
  readonly panel: RightPanel;
  readonly treeKind: AstTreeKind;
  readonly selectedId?: string;
  readonly options: PlaygroundOptions;
}

export function readLocation(): LocationState {
  const params = new URLSearchParams(window.location.search);
  const sourceId = sceneOf(params.get("source")).id;
  const panel = params.get("panel");
  return {
    sourceId,
    panel: RIGHT_PANELS.find(({ id }) => id === panel)?.id ?? "preview",
    treeKind: params.get("tree") === "syntax" ? "syntax" : "semantic",
    selectedId: params.get("node") || undefined,
    options: readOptions(params, resolveSceneOptions(sourceId)),
  };
}

export function writeLocation(state: LocationState): void {
  const current = new URL(window.location.href);
  const params = current.searchParams;
  params.set("source", state.sourceId);
  if (state.panel === "preview") params.delete("panel");
  else params.set("panel", state.panel);
  if (state.selectedId) params.set("node", state.selectedId);
  else params.delete("node");
  if (state.treeKind === "semantic") params.delete("tree");
  else params.set("tree", state.treeKind);
  writeOptions(params, state.options, resolveSceneOptions(state.sourceId));
  if (current.href !== window.location.href) {
    window.history.replaceState(window.history.state, "", current);
  }
}

function readDraft(sourceId: string): string | undefined {
  try {
    return window.localStorage.getItem(DRAFT_PREFIX + sourceId) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeDraft(sourceId: string, source: string): void {
  try {
    window.localStorage.setItem(DRAFT_PREFIX + sourceId, source);
  } catch {
    // localStorage 不可用时只丢失草稿，不影响当前会话。
  }
}

export function clearDraft(sourceId: string): void {
  try {
    window.localStorage.removeItem(DRAFT_PREFIX + sourceId);
  } catch {
    // 同上。
  }
}

/** 读取草稿或场景初始文本。 */
export function loadSource(sourceId: string): string {
  return readDraft(sourceId) ?? sourceText(sceneOf(sourceId));
}
