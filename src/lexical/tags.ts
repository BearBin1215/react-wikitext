export type ExtensionMode = "raw" | "gallery" | "pre" | "poem" | "references" | "cell" | "block";

export interface ScannedTag {
  mode: ExtensionMode | "html" | "hidden" | "include";
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrsStart: number;
  attrsEnd: number;
  after: number;
  /** 无正文时与开标签终点相同，自闭合扩展标签的空正文位于 > 前。 */
  innerEnd: number;
  stop: number;
}

export function extensionMode(name: string): ExtensionMode {
  switch (name) {
    case "gallery":
    case "pre":
    case "poem":
    case "references":
      return name;
    case "ref":
      // 引用正文在第一个换行后才接受行首块标记。
      return "cell";
    case "indicator":
      return "block";
    default:
      return "raw";
  }
}

const NAME = /[a-zA-Z][\w.:-]*/u.source;
export const TAG_NAME = new RegExp("^" + NAME + "$", "u");
const PREFIX = new RegExp("<(/?)(" + NAME + ")(?=[\t\n\f\r >]|/>)", "uy");
const CLOSING = new RegExp("</(" + NAME + ")[\t\n\f\r ]*>", "gu");

function commentEnd(source: string, start: number, end: number): number | undefined {
  for (let i = start + 4; i + 2 < end; i++) {
    if (source[i] === "-" && source.startsWith("-->", i)) return i + 3;
  }
  return undefined;
}

/** 普通 HTML 属性中的注释不会提前结束标签。 */
function htmlOpeningEnd(source: string, start: number, end: number): number | undefined {
  let cursor = start;
  while (cursor < end && source[cursor] !== ">") {
    if (source[cursor] === "<") {
      if (!source.startsWith("<!--", cursor)) return undefined;
      const comment = commentEnd(source, cursor, end);
      if (comment === undefined) return undefined;
      cursor = comment;
    } else {
      cursor++;
    }
  }
  return cursor < end ? cursor + 1 : undefined;
}

/** 扩展标签正文在第一个同名闭合标记处结束。索引仅存放本次扫描的闭合位置。 */
function closingIndex(source: string, extensions: ReadonlySet<string>): Map<string, number[]> {
  const index = new Map<string, number[]>();
  for (const match of source.matchAll(CLOSING)) {
    const name = match[1]!.toLowerCase();
    if (name !== "includeonly" && name !== "noinclude" && !extensions.has(name)) continue;
    const end = match.index + match[0].length;
    const positions = index.get(name);
    if (positions) positions.push(end);
    else index.set(name, [end]);
  }
  return index;
}

function nextClosing(positions: number[] | undefined, after: number): number | undefined {
  if (!positions) return undefined;
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (positions[mid]! <= after) lo = mid + 1;
    else hi = mid;
  }
  return positions[lo];
}

/** 展开阶段整体复制画廊与预格式化扩展，正文仍需识别图注和语言转换。 */
export function protectsExpansion(mode: ScannedTag["mode"]): boolean {
  return mode === "raw" || mode === "pre" || mode === "gallery";
}

/** 页面隐藏 includeonly 正文。模板仅在已选区内隐藏 noinclude，寻找 onlyinclude 时仍可进入其正文。 */
export function createTagScanner(
  source: string,
  extensions: ReadonlySet<string>,
  scope: { html: ReadonlySet<string> } | "transclusion",
): (start: number, end: number, selected?: boolean) => ScannedTag | number | undefined {
  let closings: Map<string, number[]> | undefined;
  // 扩展与嵌入控制标记在首个 > 结束。连续残缺的开标签复用同一段查找结果。
  let from = 0;
  let gt = -1;
  function extensionOpeningEnd(start: number, end: number): number | undefined {
    if (start < from || start > gt) from = gt = start;
    while (gt < end && source[gt] !== ">") gt++;
    return gt < end ? gt + 1 : undefined;
  }
  return (start, end, selected = false) => {
    if (start + 4 <= end && source.startsWith("<!--", start)) {
      return commentEnd(source, start, end) ?? end;
    }
    PREFIX.lastIndex = start;
    const match = PREFIX.exec(source);
    if (!match || PREFIX.lastIndex >= end) return undefined;
    const name = match[2]!.toLowerCase();
    const closing = match[1] === "/";
    const attrsStart = PREFIX.lastIndex;
    const html = scope !== "transclusion" && scope.html.has(name);
    let mode: ScannedTag["mode"];
    if (name === "onlyinclude") {
      // 选区只接受字面标记。带属性的无效标记不能遮住属性中的其他控制标签。
      if (scope === "transclusion" && (match[2] !== name || source[attrsStart] !== ">")) {
        return undefined;
      }
      mode = "hidden";
    } else if (name === "noinclude" && scope === "transclusion") {
      if (closing || !selected) return undefined;
      mode = "include";
    } else if (name === "noinclude" || (name === "includeonly" && scope === "transclusion")) {
      mode = "hidden";
    } else if (!closing && name === "includeonly") mode = "include";
    else if (!closing && extensions.has(name)) mode = extensionMode(name);
    else if (html) mode = "html";
    else return undefined;

    const after =
      mode === "html"
        ? htmlOpeningEnd(source, attrsStart, end)
        : extensionOpeningEnd(attrsStart, end);
    if (after === undefined) return undefined;
    const selfClosing = source[after - 2] === "/";
    const attrsEnd = after - 1 - Number(selfClosing);
    let stop = after;
    let innerEnd = after;
    if (mode !== "html" && mode !== "hidden") {
      if (selfClosing) innerEnd = after - 1;
      else {
        closings ??= closingIndex(source, extensions);
        const close = nextClosing(closings.get(name), after);
        if (close !== undefined && close <= end) {
          stop = close;
          innerEnd = source.lastIndexOf("</", stop - 1);
        } else if (mode === "include") innerEnd = stop = end;
        else if (html && htmlOpeningEnd(source, attrsStart, end) === after) mode = "html";
        else return undefined;
      }
    }
    return { name, closing, selfClosing, attrsStart, attrsEnd, after, mode, stop, innerEnd };
  };
}

/** 画廊按物理行划分条目。图注中的未闭合标记只延伸到本行末尾。 */
export function* galleryLines(
  source: string,
  start: number,
  end: number,
): Generator<[number, number]> {
  if (start === end) return;
  let line = start;
  for (let cursor = start; cursor < end; cursor++) {
    if (source[cursor] !== "\n") continue;
    yield [line, cursor];
    line = cursor + 1;
  }
  yield [line, end];
}
