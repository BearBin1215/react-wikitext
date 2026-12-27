import type { ScanContext } from "./context";
import { bracketUrlEnd } from "./linkExternal";
import { templateHeader } from "./templates";
import {
  createTagScanner,
  galleryLines,
  protectsExpansion,
  type ScannedTag,
} from "../../lexical/tags";

interface Opening {
  type: "braces" | "link" | "external" | "converter";
  start: number;
  width: number;
  lineBreak?: number;
  bareBreak?: boolean;
  inLabel?: boolean;
  wrappedUrlEnd?: number;
  hiddenEnd?: boolean;
}

interface Recovery {
  readonly unparsed?: ReadonlySet<number>;
  readonly pending: [number, number][];
  readonly pairs: Map<number, number | undefined>;
}

/** 每段源码只在所属作用域内配对。未闭合的起始符没有索引，扫描时按普通文字处理。 */
export function createPairs(
  ctx: Pick<ScanContext, "config" | "source" | "pageName" | "callsOnly">,
) {
  const { source, config, callsOnly } = ctx;
  const readTag = createTagScanner(source, new Set(config.ext), {
    html: new Set(config.excludes?.includes("html") ? [] : config.html.flat()),
  });
  const closes = new Map<number, number | ScannedTag>();
  // 外链与普通 HTML 在模板预处理之后才生效，其中的等号和竖线仍可分隔实参。
  const transparent = new Set<number>();
  const widths = new Map<number, 2 | 3>();
  const scopes: [number, number, ("gallery" | "references")?][] = [[0, source.length]];
  let lineBreaks: Map<number, number> | undefined;
  // 正文恢复只覆盖受影响的结束位置。预处理始终按第一次配对结果分隔字段。
  let recovered: Map<number, number | undefined> | undefined;

  function originalClose(start: number): number | undefined {
    const pair = closes.get(start);
    return typeof pair === "number" ? pair : pair?.stop;
  }

  function close(start: number): number | undefined {
    return recovered?.has(start) ? recovered.get(start) : originalClose(start);
  }

  const braces = (start: number) => widths.get(start);
  const templateContext = {
    ...ctx,
    close: originalClose,
    braces,
    nextSeparator: (start: number, end: number, delimiter: string) =>
      findSeparator(start, end, delimiter, true),
  };

  // pre 中只有语言转换标记参与配对，原样显示的标签、注释和括号不改变转换范围。
  function pairPre(start: number, end: number): void {
    if (!config.variants.length) return;
    const stack: number[] = [];
    for (let i = start; i + 1 < end; i++) {
      if (source[i] === "-" && source[i + 1] === "{") stack.push(i++);
      else if (stack.length && source[i] === "}" && source[i + 1] === "-") {
        closes.set(stack.pop()!, i + 2);
        i++;
      }
    }
  }

  function pairScope(start: number, end: number, body: boolean, recover?: Recovery): void {
    const stack: Opening[] = [];
    let unparsed: Set<number> | undefined;
    function reset(offset: number) {
      if (closes.has(offset)) recover?.pairs.set(offset, undefined);
      lineBreaks?.delete(offset);
    }
    function savePair(offset: number, stop: number, external: boolean, line?: number) {
      if (recover) recover.pairs.set(offset, stop);
      else {
        closes.set(offset, stop);
        if (external) transparent.add(offset);
      }
      if (line !== undefined) (lineBreaks ??= new Map()).set(offset, line);
    }
    // 外链在遇到左括号时预读地址。跳过的注释仍须保留区间，供目标字段和模板分隔符使用。
    const urlContext = {
      source,
      config,
      close(index: number) {
        const known = close(index);
        if (known !== undefined || !source.startsWith("<!--", index)) return known;
        const comment = readTag(index, end);
        if (typeof comment !== "number") return undefined;
        closes.set(index, comment);
        return comment;
      },
    };
    // 内链和转换标记可以跨行，但其中的可见换行仍会结束标题或表格的起始行。
    function recordBreak(offset: number, bare = true) {
      // 内链标签中的换行只影响块结构，裸换行还会中断外链。
      if (bare && stack.at(-1)?.type === "external") offset = stack.pop()!.lineBreak ?? offset;
      const parent = stack.at(-1);
      if (!parent || parent.type === "braces") return;
      parent.lineBreak ??= offset;
      if (bare) {
        parent.bareBreak = true;
        parent.wrappedUrlEnd = undefined;
      }
    }
    function abandon() {
      const opening = stack.pop()!;
      if (opening.lineBreak !== undefined) recordBreak(opening.lineBreak, !!opening.bareBreak);
    }
    let openTemplates = 0;
    let i = start;
    while (i < end) {
      const char = source[i];
      const next = i + 1 < end ? source[i + 1] : undefined;
      if (recover) {
        // 重配链接和转换标记。跳过完整标签和有效调用，调用内部单独处理，区间不重复扫描。
        if (char === "<" || char === "{") {
          const stop = originalClose(i);
          if (stop !== undefined && stop <= end && !recover.unparsed?.has(i)) {
            if (char === "{" && recover.unparsed) {
              const width = widths.get(i)!;
              recover.pending.push([i + width, stop - width]);
            }
            i = stop;
            continue;
          }
        } else if (char === "[" || char === "-") {
          reset(i);
          if (char === "[" && next === "[") reset(i + 1);
        }
      } else if (char === "<") {
        const tag = readTag(i, end);
        if (tag !== undefined) {
          closes.set(i, tag);
          if (typeof tag === "number") {
            i = tag;
            continue;
          }
          if (tag.mode === "html") {
            transparent.add(i);
            if (tag.attrsStart < tag.attrsEnd) scopes.push([tag.attrsStart, tag.attrsEnd]);
          } else if (tag.after < tag.innerEnd && !(callsOnly && protectsExpansion(tag.mode))) {
            if (tag.mode === "pre") pairPre(tag.after, tag.innerEnd);
            else if (tag.mode === "gallery" || tag.mode === "references")
              scopes.push([tag.after, tag.innerEnd, tag.mode]);
            else if (tag.mode !== "raw" && tag.mode !== "include")
              scopes.push([tag.after, tag.innerEnd]);
          }
          i = tag.stop;
          continue;
        }
      }
      if (!recover && char === "{" && next === "{") {
        const from = i;
        while (i < end && source[i] === "{") i++;
        openTemplates++;
        stack.push({ type: "braces", start: from, width: i - from });
        continue;
      }
      if (char === "[" && next === "[") {
        // 双方括号保护模板实参。内侧的外链另按首个有效 ] 闭合，二者的终点不必相邻。
        const wrappedUrlEnd = body ? bracketUrlEnd(urlContext, i + 1, end) : undefined;
        stack.push({ type: "link", start: i, width: 2, wrappedUrlEnd });
        i += 2;
        continue;
      }
      if (
        body &&
        char === "[" &&
        stack.at(-1)?.type !== "external" &&
        !stack.at(-1)?.wrappedUrlEnd
      ) {
        const afterUrl = bracketUrlEnd(urlContext, i, end);
        if (afterUrl !== undefined) {
          stack.push({ type: "external", start: i, width: 1 });
          i = afterUrl;
          continue;
        }
      }
      if (
        char === "-" &&
        next === "{" &&
        config.variants.length &&
        (recover ? !widths.has(i + 1) : i + 2 === end || source[i + 2] !== "{")
      ) {
        stack.push({ type: "converter", start: i, width: 2 });
        i += 2;
        continue;
      }
      // 双方括号保护内部文字，孤立的右花括号不得提前结束外层模板。
      if (openTemplates && char === "}" && next === "}") {
        while (stack.at(-1)?.type === "external" || stack.at(-1)?.type === "converter") {
          abandon();
        }
      }
      if (char === "\n") {
        if (body) recordBreak(i);
        i++;
        continue;
      }
      // 两个右方括号优先封闭外层内链，三个才够同时结束标签内的外链。
      if (
        char === "]" &&
        next === "]" &&
        (i + 2 === end || source[i + 2] !== "]") &&
        stack.at(-1)?.type === "external" &&
        stack.at(-2)?.type === "link"
      ) {
        abandon();
      }
      const top = stack.at(-1);
      if (
        body &&
        top?.type === "braces" &&
        stack.length > openTemplates &&
        (char === "]" || (char === "}" && next === "-"))
      )
        top.hiddenEnd = true;
      if (char === "]" && top?.wrappedUrlEnd !== undefined) {
        // IPv6 的 ] 可能同时是预处理所见的第一个右括号，正文外链从地址末尾寻找 ]。
        const marker = Math.max(i, top.wrappedUrlEnd);
        if (marker < end && source[marker] === "]") {
          savePair(top.start + 1, marker + 1, true, top.lineBreak);
          top.wrappedUrlEnd = undefined;
        }
      }
      if (char === "|" && top?.type === "link" && !top.bareBreak) top.inLabel = true;
      if (top?.type === "braces" && char === "}" && next === "}") {
        const width = top.width >= 3 && i + 2 < end && source[i + 2] === "}" ? 3 : 2;
        top.width -= width;
        const from = top.start + top.width;
        i += width;
        // 先确定实参边界。未知函数中的管道符也不能分隔外层模板。
        closes.set(from, i);
        widths.set(from, width);
        // 只有调用内确实出现了外层可能使用的结束符，才需提前判断标题是否有效。
        if (top.hiddenEnd) {
          top.hiddenEnd =
            width === 2 &&
            !templateHeader(
              templateContext,
              from + width,
              templateContext.nextSeparator(from + width, i - width, "|") ?? i - width,
            );
          if (top.hiddenEnd) (unparsed ??= new Set()).add(from);
        }
        if (top.width < 2) {
          stack.pop();
          openTemplates--;
          const parent = stack.at(-1);
          if (top.hiddenEnd && parent?.type === "braces") parent.hiddenEnd = true;
        }
        continue;
      }
      if (
        top &&
        ((char === "]" && (top.type === "external" || (top.type === "link" && next === "]"))) ||
          (char === "}" && next === "-" && top.type === "converter"))
      ) {
        i += top.width;
        savePair(top.start, i, top.type === "external", top.lineBreak);
        stack.pop();
        if (top.lineBreak !== undefined) {
          const bare = !!top.bareBreak && !top.inLabel;
          recordBreak(top.lineBreak, bare);
        }
        continue;
      }
      i++;
    }
    if (!body || recover) return;
    // 到作用域结束才能确认未闭合的花括号。失效调用还可能遮住已有链接更早的右括号。
    const unmatched =
      openTemplates &&
      stack.some(
        (opening) =>
          opening.type !== "braces" || (opening.start > start && source[opening.start - 1] === "-"),
      );
    if (!unparsed && !unmatched) return;
    recovered ??= new Map();
    const repair: Recovery = { unparsed, pending: [[start, end]], pairs: recovered };
    while (repair.pending.length) {
      const [from, to] = repair.pending.pop()!;
      pairScope(from, to, true, repair);
    }
  }
  while (scopes.length) {
    const [start, end, mode] = scopes.pop()!;
    if (mode === "gallery") {
      for (const [from, to] of galleryLines(source, start, end)) {
        if (from < to) pairScope(from, to, true);
      }
    } else {
      // 引用列表只展开直接定义，须识别外链等整体隐藏的正文范围。
      pairScope(start, end, !callsOnly || mode === "references");
    }
  }
  function findSeparator(start: number, end: number, delimiter: string, template = false) {
    for (let i = start; i < end;) {
      const stop = template ? originalClose(i) : close(i);
      if (stop !== undefined && stop <= end && !(template && transparent.has(i))) i = stop;
      else if (source.startsWith(delimiter, i) && i + delimiter.length <= end) return i;
      else i++;
    }
    return undefined;
  }

  return {
    close,
    lineBreak: (start: number) => lineBreaks?.get(start),
    tag(start: number) {
      const pair = closes.get(start);
      return typeof pair === "number" ? undefined : pair;
    },
    braces,
    nextSeparator: findSeparator,
    templateContext,
  };
}
