import { useMemo } from "react";
import type { WikitextParsedSnapshot } from "react-wikitext/ast";
import { prepareWikitext, type WikitextRenderSnapshot } from "react-wikitext/hast";
import type { WikitextViewProps } from "react-wikitext/view";
import type { AstTreeLabels, NodeInspectorLabels } from "react-wikitext/devtools";
import { serializeParseError } from "@pg/parse/errors";
import type { ParseErrorInfo } from "@pg/parse/protocol";
import { buildDevtoolsLabels, buildPrepareOptions, buildViewProps } from "@pg/harness/viewProps";
import type { PlaygroundOptions } from "@pg/state/options";

/** 准备结果；错误与解析错误分开保存。 */
interface PrepareOutcome {
  readonly prepared?: WikitextRenderSnapshot;
  readonly prepareError?: ParseErrorInfo;
}

/**
 * 只在真正影响准备的字段变化时重新执行 prepare。
 * 例如页面名、解析上限、`lang`、`dir` 不会触发清洗与插件。
 */
export function usePrepareOutcome(
  document: WikitextParsedSnapshot | undefined,
  options: PlaygroundOptions,
): PrepareOutcome {
  const { linkResolver, imageResolver, labelLanguage, externalLinkTarget, headingIdStrategy } =
    options;
  return useMemo<PrepareOutcome>(() => {
    if (!document) {
      return {};
    }
    try {
      return {
        prepared: prepareWikitext(
          document,
          buildPrepareOptions({
            linkResolver,
            imageResolver,
            labelLanguage,
            externalLinkTarget,
            headingIdStrategy,
          }),
        ),
      };
    } catch (error) {
      return { prepareError: serializeParseError(error) };
    }
  }, [document, linkResolver, imageResolver, labelLanguage, externalLinkTarget, headingIdStrategy]);
}

/** 视图属性；只在组件模式、语言、方向与标题策略变化时重建。 */
export function useViewProps(options: PlaygroundOptions): Omit<WikitextViewProps, "snapshot"> {
  const { componentsMode, lang, dir, headingIdStrategy, headingIdPrefix } = options;
  return useMemo(
    () => buildViewProps({ componentsMode, lang, dir, headingIdStrategy, headingIdPrefix }),
    [componentsMode, lang, dir, headingIdStrategy, headingIdPrefix],
  );
}

/** devtools 文案；只随展示语言变化。 */
export function useDevtoolsLabels(options: PlaygroundOptions): {
  tree?: Partial<AstTreeLabels>;
  inspector?: Partial<NodeInspectorLabels>;
} {
  const { labelLanguage } = options;
  return useMemo(() => buildDevtoolsLabels({ labelLanguage }), [labelLanguage]);
}
