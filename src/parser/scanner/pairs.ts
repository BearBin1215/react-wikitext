import type { ScanContext } from "./context";
import { bracketUrlEnd } from "./linkExternal";
import { createTagScanner, galleryLines, type ScannedTag } from "../../lexical/tags";

interface Opening {
  type: "braces" | "link" | "external" | "converter";
  start: number;
  width: number;
  lineBreak?: number;
  bareBreak?: boolean;
  inLabel?: boolean;
  wrappedUrlEnd?: number;
}

/** 每段源码只在所属作用域内配对。未闭合的起始符没有索引，扫描时按普通文字处理。 */
export function createPairs(ctx: Pick<ScanContext, "config" | "source">) {
  const { source, config } = ctx;
  const readTag = createTagScanner(source, new Set(config.ext), {
    html: new Set(config.excludes?.includes("html") ? [] : config.html.flat()),
  });
  const closes = new Map<number, number | ScannedTag>();
  // 外链与普通 HTML 在模板预处理之后才生效，其中的等号和竖线仍可分隔实参。
  const transparent = new Set<number>();
  const widths = new Map<number, 2 | 3>();
  const scopes: [number, number, "gallery"?][] = [[0, source.length]];
  let lineBreaks: Map<number, { offset: number; bare: boolean }> | undefined;

  function close(start: number): number | undefined {
    const pair = closes.get(start);
    return typeof pair === "number" ? pair : pair?.stop;
  }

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

  function saveBreak(start: number, offset: number, bare: boolean) {
    (lineBreaks ??= new Map()).set(start, { offset, bare });
  }

  function pairScope(start: number, end: number, recover = false): void {
    const stack: Opening[] = [];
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
        // 单括号外链可能占用外层内链的第一个 ]，恢复时须按新的父容器重新配对。
        if (char === "[" && transparent.delete(i)) {
          closes.delete(i);
          lineBreaks?.delete(i);
        }
        const stop = close(i);
        if (stop !== undefined) {
          const line = lineBreaks?.get(i);
          if (line) recordBreak(line.offset, line.bare);
          i = stop;
          continue;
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
          } else if (tag.after < tag.innerEnd) {
            if (tag.mode === "pre") pairPre(tag.after, tag.innerEnd);
            else if (tag.mode === "gallery") scopes.push([tag.after, tag.innerEnd, "gallery"]);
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
        const wrappedUrlEnd = bracketUrlEnd(urlContext, i + 1, end);
        stack.push({ type: "link", start: i, width: 2, wrappedUrlEnd });
        i += 2;
        continue;
      }
      if (char === "[" && stack.at(-1)?.type !== "external" && !stack.at(-1)?.wrappedUrlEnd) {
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
        recordBreak(i++);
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
      if (char === "]" && top?.wrappedUrlEnd !== undefined) {
        // IPv6 的 ] 可能同时是预处理所见的第一个右括号，正文外链从地址末尾寻找 ]。
        const marker = Math.max(i, top.wrappedUrlEnd);
        if (marker < end && source[marker] === "]") {
          closes.set(top.start + 1, marker + 1);
          transparent.add(top.start + 1);
          if (top.lineBreak !== undefined) saveBreak(top.start + 1, top.lineBreak, false);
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
        if (top.width < 2) {
          stack.pop();
          openTemplates--;
        }
        continue;
      }
      if (
        top &&
        ((char === "]" && (top.type === "external" || (top.type === "link" && next === "]"))) ||
          (char === "}" && next === "-" && top.type === "converter"))
      ) {
        i += top.width;
        if (top.type === "external") transparent.add(top.start);
        closes.set(top.start, i);
        stack.pop();
        if (top.lineBreak !== undefined) {
          const bare = !!top.bareBreak && !top.inLabel;
          saveBreak(top.start, top.lineBreak, bare);
          recordBreak(top.lineBreak, bare);
        }
        continue;
      }
      i++;
    }
    // 只有作用域结束时仍未闭合的花括号才可退回文字。提前弹栈会改变外层调用的参数。
    if (
      openTemplates &&
      stack.some(
        (opening) =>
          opening.type !== "braces" || (opening.start > start && source[opening.start - 1] === "-"),
      )
    ) {
      const first = stack[0]!;
      const from =
        first.type === "braces" && first.start > start && source[first.start - 1] === "-"
          ? first.start - 1
          : first.start;
      pairScope(from, end, true);
    }
  }
  while (scopes.length) {
    const [start, end, mode] = scopes.pop()!;
    if (mode === "gallery") {
      for (const [from, to] of galleryLines(source, start, end)) {
        if (from < to) pairScope(from, to);
      }
    } else pairScope(start, end);
  }
  function nextSeparator(start: number, end: number, delimiter: string, template = false) {
    for (let i = start; i < end;) {
      const stop = close(i);
      if (stop !== undefined && stop <= end && !(template && transparent.has(i))) i = stop;
      else if (source.startsWith(delimiter, i) && i + delimiter.length <= end) return i;
      else i++;
    }
    return undefined;
  }

  function split(
    start: number,
    end: number,
    delimiter: string,
    limit = Infinity,
    template = false,
  ) {
    const positions: number[] = [];
    while (start < end && positions.length < limit) {
      const pos = nextSeparator(start, end, delimiter, template);
      if (pos === undefined) break;
      positions.push(pos);
      start = pos + delimiter.length;
    }
    return positions;
  }
  return {
    close,
    lineBreak: (start: number) => lineBreaks?.get(start)?.offset,
    tag(start: number) {
      const pair = closes.get(start);
      return typeof pair === "number" ? undefined : pair;
    },
    braces: (start: number) => widths.get(start),
    nextSeparator,
    split,
    splitTemplate: (start: number, end: number, delimiter: string, limit?: number) =>
      split(start, end, delimiter, limit, true),
  };
}
