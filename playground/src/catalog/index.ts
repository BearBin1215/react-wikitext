import { DEFAULT_OPTIONS, SCENE_DEFAULTS, type PlaygroundOptions } from "@pg/state/options";
import { SCENE_GROUP_LABELS, SOURCES, type SceneDefinition } from "./sources";

export {
  SCENE_GROUP_LABELS,
  SOURCE_GROUPS,
  sourceText,
  type SceneDefinition,
  type SceneControlId,
} from "./sources";

const byId = new Map(SOURCES.map((scene) => [scene.id, scene]));

export function sceneOf(id: string | null): SceneDefinition {
  return byId.get(id ?? "") ?? byId.get("basic")!;
}

export const SCENE_MENU = Object.entries(SCENE_GROUP_LABELS).map(([id, title]) => ({
  id,
  title,
  items: SOURCES.filter((scene) => scene.sceneGroup === id),
}));

/** 切换场景时只重置场景控件，保留全局和高级选项。 */
export function resolveSceneOptions(id: string, current = DEFAULT_OPTIONS): PlaygroundOptions {
  return {
    ...current,
    ...SCENE_DEFAULTS,
    ...sceneOf(id).preset,
  };
}
