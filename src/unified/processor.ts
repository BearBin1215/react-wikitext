import type { Root } from "hast";
import type { VFile } from "vfile";
import type { WikitextParsedSnapshot } from "../snapshots/parsed";
import type { WikitextRenderSnapshot } from "../snapshots/render";
import type { WikitextRoot } from "../ast/model";
import { WikitextPrepareError } from "../core/errors";
import type { WikitextParseOptions, WikitextParser } from "../parser/types";
import { prepareWikitext, prepareWikitextAsync } from "../hast/prepare";
import { wrapPrepareError } from "../hast/stages";
import { resolvePrepareSettings } from "../hast/settings";
import type { WikitextPrepareOptions } from "../hast/types";

/** 读取处理器写入的解析快照；供插件与消费方类型化访问。 */
export function getWikitextSnapshot(file: unknown): WikitextParsedSnapshot | undefined {
  return (file as VFile | undefined)?.data?.wikitextDocument;
}

/** 读取处理器写入的渲染快照；供消费方类型化访问。 */
export function getWikitextRenderSnapshot(file: unknown): WikitextRenderSnapshot | undefined {
  return (file as VFile | undefined)?.data?.wikitextRenderDocument;
}

/** 单个阶段的 transformer；`undefined` 表示保持当前树。 */
export type WikitextTreeTransformer<Tree> = (
  tree: Tree,
  // 插件通常直接标注 VFile；这里保持宽松，避免公共声明绑定内部打包的 vfile 类型。
  file: any,
) => Tree | undefined | void | Promise<Tree | undefined | void>;

/** unified 插件工厂；返回值是处理该阶段树的 transformer。 */
export type WikitextTreePlugin<Tree> = (
  this: unknown,
  // 插件选项形态由具体插件决定，这里不绑定单一签名。
  ...args: any[]
) => WikitextTreeTransformer<Tree>;

/** 插件列表；元素可以是插件函数或 `[plugin, options]` 元组。 */
export type WikitextTreePlugins<Tree> = readonly (
  | WikitextTreePlugin<Tree>
  | readonly [WikitextTreePlugin<Tree>, ...any[]]
)[];

/** 创建处理器时的选项；准备设置与 `prepareWikitext` 完全一致。 */
export interface WikitextProcessorOptions extends Omit<
  WikitextPrepareOptions,
  "wikitextPlugins" | "rehypePlugins"
> {
  /** 解析器。`/unified` 不加载默认解析器，必须显式提供。 */
  readonly parser: WikitextParser;
  /** 解析选项。 */
  readonly parseOptions?: WikitextParseOptions;
  /** 初始的语义树插件；也可以之后用 `useWikitext` 追加。 */
  readonly wikitextPlugins?: WikitextTreePlugins<WikitextRoot>;
  /** 初始的 HAST 插件；也可以之后用 `useHast` 追加。 */
  readonly rehypePlugins?: WikitextTreePlugins<Root>;
}

/**
 * 固定顺序的处理器：解析 → 语义树插件 → 转 HAST → HAST 插件 → 清洗与最终整理。
 *
 * 最终阶段由库在内部追加，宿主无法把插件排在清洗之后，因此从处理器拿到的
 * 渲染快照始终与最终输出一致。
 */
export interface WikitextProcessor {
  /** 追加处理语义树的插件；在转换为 HAST 之前运行。 */
  useWikitext(...plugins: WikitextTreePlugins<WikitextRoot>): WikitextProcessor;
  /** 追加处理 HAST 的插件；在清洗与最终整理之前运行。 */
  useHast(...plugins: WikitextTreePlugins<Root>): WikitextProcessor;
  /** 异步运行；插件可以返回 Promise。失败时以 `WikitextPrepareError` 拒绝。 */
  run(source: string): Promise<WikitextRenderSnapshot>;
  /**
   * 同步运行；遇到异步插件时抛 `ASYNC_PLUGIN_IN_SYNC_PATH`。
   * 其余失败统一包装为 `WikitextPrepareError`。
   */
  runSync(source: string): WikitextRenderSnapshot;
}

function invalidProcessor(message: string): never {
  throw new WikitextPrepareError("PREPARE_FAILED", message, { stage: "prepare" });
}

/**
 * 创建一个固定顺序的 wikitext 处理器。
 *
 * 与直接拼装 unified 插件相比，最终清洗阶段由库内部追加，宿主插件永远在清洗之前运行；
 * 因此不需要、也无法把插件排在最终整理之后。
 * @param options 解析器、解析选项与准备设置。
 * @throws 缺少 options 或 parser 时抛 `WikitextPrepareError`（`PREPARE_FAILED`）；
 *   准备设置非法时同样抛出。
 */
export function createWikitextProcessor(options: WikitextProcessorOptions): WikitextProcessor {
  if (!options || typeof options !== "object") {
    invalidProcessor("createWikitextProcessor requires an options object.");
  }
  const { parser, parseOptions, wikitextPlugins, rehypePlugins, ...prepareOptions } = options;
  if (!parser || typeof parser.parse !== "function") {
    invalidProcessor("createWikitextProcessor requires a parser with parse().");
  }
  // 提前校验设置，避免等到每次运行才失败。
  resolvePrepareSettings(prepareOptions);

  const wikiStage = [...(wikitextPlugins ?? [])];
  const hastStage = [...(rehypePlugins ?? [])];

  // 在解析前固定两个阶段的注册列表，运行期间追加的插件从下一次调用起生效。
  const optionsForRun = (): WikitextPrepareOptions => ({
    ...prepareOptions,
    wikitextPlugins: [...wikiStage],
    rehypePlugins: [...hastStage],
  });

  const processor: WikitextProcessor = {
    useWikitext(...plugins) {
      wikiStage.push(...plugins);
      return processor;
    },
    useHast(...plugins) {
      hastStage.push(...plugins);
      return processor;
    },
    async run(source) {
      const settings = optionsForRun();
      try {
        return await prepareWikitextAsync(parser.parse(source, parseOptions), settings);
      } catch (error) {
        return wrapPrepareError("run", error, "Wikitext processor failed during");
      }
    },
    runSync(source) {
      const settings = optionsForRun();
      try {
        return prepareWikitext(parser.parse(source, parseOptions), settings);
      } catch (error) {
        return wrapPrepareError("runSync", error, "Wikitext processor failed during");
      }
    },
  };
  return processor;
}
