/**
 * 文件参数的唯一词表：语法解析（哪些键算具名参数）与语义派生（哪些键映射到渲染字段）共用，
 * 避免两侧对“具名参数”的认知不一致。
 */

/** 允许写成 `key=value` 的文件参数键；大小写与键两侧空白不影响识别。 */
export const FILE_KEY_VALUE_KEYS: ReadonlySet<string> = new Set([
  "alt",
  "caption",
  "class",
  "lang",
  "link",
  "manualthumb",
  "page",
  "upright",
  "width",
]);

/** 显示格式关键字；同名参数也按格式处理。 */
export const FILE_FORMAT_NAMES: ReadonlySet<string> = new Set([
  "thumbnail",
  "manualthumb",
  "framed",
  "frameless",
]);

/** 水平对齐关键字。 */
export const FILE_ALIGNMENT_NAMES: ReadonlySet<string> = new Set([
  "left",
  "right",
  "center",
  "none",
]);

/** 垂直对齐关键字。 */
export const FILE_VERTICAL_ALIGNMENT_NAMES: ReadonlySet<string> = new Set([
  "baseline",
  "sub",
  "super",
  "top",
  "text-top",
  "middle",
  "bottom",
  "text-bottom",
]);

/** 不带值的开关类关键字。 */
export const FILE_FLAG_NAMES: ReadonlySet<string> = new Set(["border"]);

/** 尺寸参数解析出的合法维度；0 等无效值不会出现。 */
export interface FileSizeValue {
  readonly width?: number;
  readonly height?: number;
}

/**
 * 单个尺寸参数值的解析：`200`、`200px`、`200x100px`、`x100px`（px 可省略）；
 * 本地化后缀与 `mediawiki.json` 的 img_width 别名保持一致。
 */
const FILE_SIZE_VALUE = /^(\d*)(?:x(\d*))?\s*(?:px|像素|ピクセル)?\s*$/u;

/** 解析尺寸参数；没有任何大于 0 的维度时返回 `undefined`。 */
export function parseFileSize(value: string): FileSizeValue | undefined {
  const match = FILE_SIZE_VALUE.exec(value.trim());
  if (!match) {
    return undefined;
  }
  const width = Number.parseInt(match[1] ?? "", 10);
  const height = Number.parseInt(match[2] ?? "", 10);
  const validWidth = Number.isFinite(width) && width > 0;
  const validHeight = Number.isFinite(height) && height > 0;
  if (!validWidth && !validHeight) {
    return undefined;
  }
  return {
    ...(validWidth ? { width } : {}),
    ...(validHeight ? { height } : {}),
  };
}

/** MediaWiki 新媒体 DOM 中会生成块级 `figure` 的格式关键字。 */
const BLOCK_LAYOUT_FORMATS: ReadonlySet<string> = new Set([
  "thumbnail",
  "thumb",
  "framed",
  "frame",
  "manualthumb",
]);

/**
 * MediaWiki 新媒体 DOM 下文件是否使用块级 `figure` 包装。
 * 缩略图、framed 与任何显式水平对齐都是块级；frameless 只有带对齐时才是。
 */
export function fileLayoutIsBlock(parameters: readonly { readonly name: string }[]): boolean {
  let blockFormat = false;
  let alignment = false;
  for (let index = parameters.length - 1; index >= 0; index--) {
    const name = parameters[index]!.name;
    blockFormat ||= BLOCK_LAYOUT_FORMATS.has(name);
    alignment ||= FILE_ALIGNMENT_NAMES.has(name);
    if (blockFormat && alignment) {
      break;
    }
  }
  return blockFormat || alignment;
}
