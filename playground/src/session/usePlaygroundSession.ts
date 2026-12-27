import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { DEFAULT_MAX_SOURCE_LENGTH } from "react-wikitext/parse";
import type { WikitextParsedSnapshot } from "react-wikitext/ast";
import { findNodeAtOffset } from "react-wikitext/query";
import {
  findAstTreeNode,
  getNodeRange,
  isSyntaxNode,
  restoreSelectedId,
  snapshotSelection,
  type AstTreeKind,
  type AstTreeNode,
} from "react-wikitext/devtools";
import { sceneOf, sourceText } from "@pg/catalog";
import { useParseScheduler } from "@pg/parse/useParseScheduler";
import type { PlaygroundOptions } from "@pg/state/options";
import { useStatusFacts } from "@pg/ui/facts";
import {
  clearDraft,
  readLocation,
  writeDraft,
  writeLocation,
  type RightPanel,
} from "./persistence";
import { createInitialState, sessionReducer } from "./reducer";
import { useDevtoolsLabels, usePrepareOutcome, useViewProps } from "./selectors";

function flushDraft(target: { sourceId: string; source: string }): void {
  if (target.source === sourceText(sceneOf(target.sourceId))) {
    clearDraft(target.sourceId);
  } else {
    writeDraft(target.sourceId, target.source);
  }
}

export function usePlaygroundSession() {
  const [initial] = useState(readLocation);
  const [state, dispatch] = useReducer(sessionReducer, initial, createInitialState);
  const scene = sceneOf(state.sourceId);
  const source = state.source;
  const parseSource = useMemo(() => scene.transformSource?.(source) ?? source, [scene, source]);

  const scheduler = useParseScheduler({
    key: state.sourceId,
    source: parseSource,
    configKey: state.options.parserConfig,
    pageName: state.options.pageName,
    maxSourceLength: state.options.maxSourceLength,
    maxNodeCount: state.options.maxNodeCount,
    expandTemplates: state.options.expandTemplates,
    expandFallback: state.options.expandFallback,
  });
  // 只有属于当前输入源的结果才采用；切换后旧结果不会闪回。
  const result = scheduler.result?.key === state.sourceId ? scheduler.result : undefined;
  const doc = result?.doc;
  const { prepared, prepareError } = usePrepareOutcome(doc, state.options);
  const viewProps = useViewProps(state.options);
  const devtoolsLabels = useDevtoolsLabels(state.options);

  const selectedNode = useMemo<AstTreeNode | undefined>(() => {
    if (!doc || !state.selectedId) {
      return undefined;
    }
    return findAstTreeNode(doc, state.selectedId, state.treeKind);
  }, [doc, state.selectedId, state.treeKind]);
  const selectedRange = useMemo(() => {
    const range = selectedNode ? getNodeRange(selectedNode) : undefined;
    return range && range[0] !== range[1] ? range : undefined;
  }, [selectedNode]);
  const semanticSelected =
    state.treeKind === "semantic" && selectedNode && !isSyntaxNode(selectedNode)
      ? selectedNode
      : undefined;

  const facts = useStatusFacts({
    executedInWorker: result?.origin === "worker",
    durationMs: result?.durationMs,
    doc,
    prepared,
    expansion: result?.expansion,
    configKey: state.options.parserConfig,
    sourceLength: source.length,
    maxSourceLength: state.options.maxSourceLength ?? DEFAULT_MAX_SOURCE_LENGTH,
    maxNodeCount:
      state.options.maxNodeCount ??
      (scheduler.parsing || result?.error ? undefined : doc?.meta.limits.maxSemanticNodes),
  });

  const baseSource = useMemo(() => sourceText(scene), [scene]);
  const dirty = state.source !== baseSource;

  // 文档更新后按 range 恢复选区；切换输入源时丢弃上一份快照。
  const previous = useRef<{ key: string; doc?: WikitextParsedSnapshot }>({ key: state.sourceId });
  useEffect(() => {
    const prev = previous.current;
    previous.current = { key: state.sourceId, doc };
    if (!doc || !state.selectedId || prev.key !== state.sourceId) return;
    if (!prev.doc || prev.doc === doc) {
      if (!selectedNode) dispatch({ type: "selectNode" });
      return;
    }
    const snapshot = snapshotSelection(prev.doc, state.selectedId, state.treeKind);
    dispatch({ type: "selectNode", id: restoreSelectedId(doc, snapshot, state.treeKind) });
  }, [doc, selectedNode, state.sourceId, state.selectedId, state.treeKind]);

  // 编辑时延迟写入，切换场景或离开页面前保存最后一次输入。
  const draft = useRef({ sourceId: state.sourceId, source: state.source });
  useEffect(() => {
    draft.current = { sourceId: state.sourceId, source: state.source };
    if (state.source === baseSource) {
      clearDraft(state.sourceId);
      return;
    }
    const timer = setTimeout(() => writeDraft(state.sourceId, state.source), 300);
    return () => clearTimeout(timer);
  }, [state.sourceId, state.source, baseSource]);
  useEffect(() => {
    const flush = (): void => flushDraft(draft.current);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => writeLocation(state), 150);
    return () => clearTimeout(timer);
  }, [state]);

  const editSource = useCallback((nextSource: string) => {
    dispatch({ type: "editSource", source: nextSource });
  }, []);
  const selectScene = useCallback((sourceId: string) => {
    if (sourceId !== draft.current.sourceId) {
      flushDraft(draft.current);
      dispatch({ type: "selectScene", sourceId });
    }
  }, []);
  const resetSource = useCallback(() => {
    dispatch({ type: "resetSource" });
  }, []);
  const patchOptions = useCallback((patch: Partial<PlaygroundOptions>) => {
    dispatch({ type: "patchOptions", patch });
  }, []);
  const resetOptions = useCallback(() => {
    dispatch({ type: "resetOptions" });
  }, []);
  const selectPanel = useCallback((panel: RightPanel) => {
    dispatch({ type: "selectPanel", panel });
  }, []);
  const switchTree = useCallback((kind: AstTreeKind) => {
    dispatch({ type: "switchTree", treeKind: kind });
  }, []);
  const selectNode = useCallback((id: string | undefined, kind?: AstTreeKind) => {
    dispatch({ type: "selectNode", id, treeKind: kind });
  }, []);
  const selectAtOffset = useCallback(
    (offset: number) => {
      // 选区偏移来自编辑器文本；只有归一化后的源码与之逐字一致时才能直接映射。
      if (!doc || doc.source !== source || offset > source.length) {
        return;
      }
      selectNode(findNodeAtOffset(doc, offset)?.id, "semantic");
    },
    [doc, source, selectNode],
  );

  return {
    state,
    scene,
    parseSource,
    doc,
    parseError: result?.error,
    parsing: scheduler.parsing,
    workerAvailable: scheduler.workerAvailable,
    prepared,
    prepareError,
    viewProps,
    devtoolsLabels,
    selectedNode,
    selectedRange,
    semanticSelected,
    facts,
    dirty,
    editSource,
    selectScene,
    resetSource,
    patchOptions,
    resetOptions,
    selectPanel,
    switchTree,
    selectNode,
    selectAtOffset,
  };
}
