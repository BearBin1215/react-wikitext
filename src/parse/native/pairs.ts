import type { ScanContext } from "./context";
import { bracketUrlEnd } from "./linkExternal";
import { createTagScanner, type ScannedTag } from "./tags";

type Opening = { type: "braces" | "link" | "external" | "converter"; start: number; width: number };

/** 每段源码只在所属作用域内配对。未闭合的起始符没有索引，扫描时按普通文字处理。 */
export function createPairs(ctx: Pick<ScanContext, "config" | "source">) {
  const { source, config } = ctx;
  const readTag = createTagScanner(source, config);
  const closes = new Map<number, number | ScannedTag>();
  // 外链与普通 HTML 在模板预处理之后才生效，其中的等号和竖线仍可分隔实参。
  const transparent = new Set<number>();
  const widths = new Map<number, 2 | 3>();
  const scopes: [number, number][] = [[0, source.length]];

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

  while (scopes.length) {
    const [start, end] = scopes.pop()!;
    const stack: Opening[] = [];
    let openTemplates = 0;
    let i = start;
    while (i < end) {
      const char = source[i];
      const next = i + 1 < end ? source[i + 1] : undefined;
      if (char === "<") {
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
            else if (tag.mode !== "raw" && tag.mode !== "include")
              scopes.push([tag.after, tag.innerEnd]);
          }
          i = tag.stop;
          continue;
        }
      }
      if (char === "{" && next === "{") {
        const from = i;
        while (i < end && source[i] === "{") i++;
        openTemplates++;
        stack.push({ type: "braces", start: from, width: i - from });
        continue;
      }
      if (char === "[" && next === "[") {
        stack.push({ type: "link", start: i, width: 2 });
        i += 2;
        continue;
      }
      if (char === "[") {
        const afterUrl = bracketUrlEnd(ctx, i, end);
        if (afterUrl !== undefined) {
          stack.push({ type: "external", start: i, width: 1 });
          i = afterUrl;
          continue;
        }
      }
      if (char === "-" && next === "{" && config.variants.length) {
        stack.push({ type: "converter", start: i, width: 2 });
        i += 2;
        continue;
      }
      // 双方括号保护内部文字，孤立的右花括号不得提前结束外层模板。
      if (openTemplates && char === "}" && next === "}") {
        while (stack.at(-1)?.type === "external" || stack.at(-1)?.type === "converter") stack.pop();
      }
      const top = stack.at(-1);
      if (top?.type === "external" && char === "\n") stack.pop();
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
        // 外层双方括号仍保护模板参数。若目标是 URL，正文可以从内侧方括号识别外链。
        if (top.type === "link" && bracketUrlEnd(ctx, top.start + 1, i - 2) !== undefined) {
          closes.set(top.start + 1, i - 1);
          transparent.add(top.start + 1);
        }
        if (top.type === "external") transparent.add(top.start);
        closes.set(top.start, i);
        stack.pop();
        continue;
      }
      i++;
    }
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
