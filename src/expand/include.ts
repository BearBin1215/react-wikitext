import type { WikitextRange } from "../ast/model";
import { isRawExtension } from "./syntax";

interface IncludeTag {
  readonly name: "noinclude" | "includeonly" | "onlyinclude";
  readonly kind: "open" | "close" | "self";
  readonly start: number;
  readonly end: number;
}

/** 过滤先于语法编译。扫描控制标签时直接越过注释和原文扩展，无需另存受保护区间。 */
function scanTags(source: string): { tags: IncludeTag[]; only: boolean } {
  const tags: IncludeTag[] = [];
  const marker = /<!--|<(\/?)([a-zA-Z]+)(?=[\t\n\f\r >]|\/>)/gu;
  const closingTail = /[\t\n\f\r ]*>/uy;
  const closings = new Map<string, RegExp | null>();
  let opened = false;
  let only = false;
  let match;
  while ((match = marker.exec(source))) {
    const start = match.index;
    if (match[0] === "<!--") {
      const close = source.indexOf("-->", marker.lastIndex);
      if (close < 0) break;
      marker.lastIndex = close + 3;
      continue;
    }

    const closing = match[1] === "/";
    const name = match[2]!.toLowerCase();
    if (name === "onlyinclude") {
      // MediaWiki 只用这两个字面标记切换选区，不接受属性、空白或大小写变体。
      if (match[2] !== name || source[marker.lastIndex] !== ">") continue;
      const end = ++marker.lastIndex;
      if (!closing) opened = true;
      else if (opened) only = true;
      tags.push({ name, kind: closing ? "close" : "open", start, end });
      continue;
    }

    if (name !== "noinclude" && name !== "includeonly" && (closing || !isRawExtension(name))) {
      continue;
    }
    if (closing && name === "noinclude") {
      closingTail.lastIndex = marker.lastIndex;
      if (!closingTail.test(source)) continue;
      marker.lastIndex = closingTail.lastIndex;
      tags.push({ name, kind: "close", start, end: marker.lastIndex });
      continue;
    }
    const gt = source.indexOf(">", marker.lastIndex);
    if (gt < 0) break;
    const end = gt + 1;
    marker.lastIndex = end;
    const selfClosing = source[gt - 1] === "/";
    if (name === "noinclude" || name === "includeonly") {
      tags.push({ name, kind: closing ? "close" : selfClosing ? "self" : "open", start, end });
      continue;
    }

    if (selfClosing) continue;
    // 每种原文标签最多查找失败一次。未闭合时保留开标签并继续识别后文。
    let close = closings.get(name);
    if (close === null) continue;
    if (!close) {
      close = new RegExp("</" + name + "[\\t\\n\\f\\r ]*>", "gi");
      closings.set(name, close);
    }
    close.lastIndex = end;
    if (close.test(source)) marker.lastIndex = close.lastIndex;
    else closings.set(name, null);
  }
  return { tags, only };
}

/** 模板嵌入过滤结果：有效正文与它在原模板源码中保留的片段。 */
interface IncludeFilterResult {
  readonly text: string;
  /** 保留片段在输入源码中的范围，按源码顺序排列；片段之间即为被删除内容。 */
  readonly kept: readonly WikitextRange[];
}

/** 按源码顺序切换嵌入状态。选区外只寻找 onlyinclude，选区内的 noinclude 到首个闭合处结束。 */
export function filterTransclusionSource(source: string): IncludeFilterResult {
  const { tags, only } = scanTags(source);
  const kept: WikitextRange[] = [];
  let state: "outside" | "keep" | "skip" = only ? "outside" : "keep";
  let cursor = 0;
  for (const { name, kind, start, end } of tags) {
    if (state === "outside") {
      if (name === "onlyinclude" && kind === "open") {
        state = "keep";
        cursor = end;
      }
      continue;
    }
    if (state === "skip") {
      if (name === "noinclude" && kind === "close") {
        state = "keep";
        cursor = end;
      }
      continue;
    }
    if (name === "onlyinclude") {
      if (!only || kind !== "close") continue;
      state = "outside";
    } else if (name === "noinclude") {
      if (kind === "close") continue;
      if (kind === "open") state = "skip";
    }
    if (cursor < start) kept.push([cursor, start]);
    cursor = end;
  }
  if (state === "keep" && cursor < source.length) kept.push([cursor, source.length]);
  return { text: kept.map(([start, end]) => source.slice(start, end)).join(""), kept };
}
