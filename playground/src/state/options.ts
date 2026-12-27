import type { WikitextHeadingIdStrategy } from "react-wikitext/ast";
import { PARSER_CONFIG_KEYS, type ParserConfigKey } from "@pg/parse/configs";

export const LABEL_LANGUAGES = ["zh", "en"] as const;
export type LabelLanguage = (typeof LABEL_LANGUAGES)[number];

export const VIEW_LANGS = ["none", "zh-CN", "en", "ar"] as const;
type ViewLang = (typeof VIEW_LANGS)[number];

export const VIEW_DIRS = ["none", "ltr", "rtl"] as const;
type ViewDir = (typeof VIEW_DIRS)[number];

export const EXTERNAL_LINK_TARGETS = ["_blank", "_self"] as const;
type ExternalLinkTarget = (typeof EXTERNAL_LINK_TARGETS)[number];

export const HEADING_STRATEGIES = ["instance", "mediawiki", "none"] as const;

export const COMPONENTS_MODES = ["none", "demo", "throwing"] as const;
type ComponentsMode = (typeof COMPONENTS_MODES)[number];

export const DEFAULT_HEADING_PREFIX = "wikitext-heading-";
export const EXPANDED_DEPTH_OPTIONS = [0, 1, 2, 3, 4, 5] as const;

export interface PlaygroundOptions {
  parserConfig: ParserConfigKey;
  pageName: string;
  maxSourceLength?: number;
  maxNodeCount?: number;
  labelLanguage: LabelLanguage;
  lang: ViewLang;
  dir: ViewDir;
  externalLinkTarget: ExternalLinkTarget;
  headingIdStrategy: WikitextHeadingIdStrategy;
  headingIdPrefix: string;
  expandedDepth: number;
  expandTemplates: boolean;
  expandFallback: boolean;
  linkResolver: boolean;
  imageResolver: boolean;
  componentsMode: ComponentsMode;
}

export const SCENE_DEFAULTS = {
  expandTemplates: false,
  expandFallback: false,
  linkResolver: false,
  imageResolver: false,
  componentsMode: "none",
  maxSourceLength: undefined,
} satisfies Partial<PlaygroundOptions>;

export const DEFAULT_OPTIONS: PlaygroundOptions = {
  parserConfig: "mediawiki",
  pageName: "Playground",
  labelLanguage: "zh",
  lang: "zh-CN",
  dir: "none",
  externalLinkTarget: "_blank",
  headingIdStrategy: "instance",
  headingIdPrefix: DEFAULT_HEADING_PREFIX,
  expandedDepth: 2,
  ...SCENE_DEFAULTS,
};

function readChoice<T extends string>(
  params: URLSearchParams,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = params.get(key);
  return allowed.find((choice) => choice === value) ?? fallback;
}

export function parsePositiveInteger(value: string | null): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : undefined;
}

function readBoolean(value: string | null, fallback: boolean): boolean {
  return value === null ? fallback : value === "1" || value === "true";
}

export function readOptions(
  params: URLSearchParams,
  defaults: PlaygroundOptions,
): PlaygroundOptions {
  const depth = Number(params.get("depth") ?? defaults.expandedDepth);
  return {
    parserConfig: readChoice(params, "config", PARSER_CONFIG_KEYS, defaults.parserConfig),
    pageName: params.get("page") ?? defaults.pageName,
    // 显式空值表示已清除场景预设的上限。
    maxSourceLength: params.has("maxSource")
      ? parsePositiveInteger(params.get("maxSource"))
      : defaults.maxSourceLength,
    maxNodeCount: parsePositiveInteger(params.get("maxNodes")),
    labelLanguage: readChoice(params, "labels", LABEL_LANGUAGES, defaults.labelLanguage),
    lang: readChoice(params, "lang", VIEW_LANGS, defaults.lang),
    dir: readChoice(params, "dir", VIEW_DIRS, defaults.dir),
    externalLinkTarget: readChoice(
      params,
      "target",
      EXTERNAL_LINK_TARGETS,
      defaults.externalLinkTarget,
    ),
    headingIdStrategy: readChoice(
      params,
      "heading",
      HEADING_STRATEGIES,
      defaults.headingIdStrategy,
    ),
    headingIdPrefix: params.get("prefix") ?? defaults.headingIdPrefix,
    expandedDepth:
      EXPANDED_DEPTH_OPTIONS.find((value) => value === depth) ?? defaults.expandedDepth,
    expandTemplates: readBoolean(params.get("expand"), defaults.expandTemplates),
    expandFallback: readBoolean(params.get("fallback"), defaults.expandFallback),
    linkResolver: readBoolean(params.get("link"), defaults.linkResolver),
    imageResolver: readBoolean(params.get("image"), defaults.imageResolver),
    componentsMode: readChoice(params, "components", COMPONENTS_MODES, defaults.componentsMode),
  };
}

export function writeOptions(
  params: URLSearchParams,
  options: PlaygroundOptions,
  defaults: PlaygroundOptions,
): void {
  function write(key: string, field: keyof PlaygroundOptions): void {
    const value = options[field];
    if (value === defaults[field]) {
      params.delete(key);
    } else {
      params.set(key, String(value ?? ""));
    }
  }
  write("config", "parserConfig");
  write("page", "pageName");
  write("maxSource", "maxSourceLength");
  write("maxNodes", "maxNodeCount");
  write("labels", "labelLanguage");
  write("lang", "lang");
  write("dir", "dir");
  write("target", "externalLinkTarget");
  write("heading", "headingIdStrategy");
  write("prefix", "headingIdPrefix");
  write("depth", "expandedDepth");
  write("components", "componentsMode");
  params.set("expand", options.expandTemplates ? "1" : "0");
  params.set("fallback", options.expandFallback ? "1" : "0");
  params.set("link", options.linkResolver ? "1" : "0");
  params.set("image", options.imageResolver ? "1" : "0");
}
