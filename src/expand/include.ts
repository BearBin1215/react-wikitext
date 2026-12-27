import type { WikitextRange } from "../ast/model";
import { assertSourceLength, normalizeSource } from "../ast/source";
import {
  copySourceSegment,
  effectiveSourceId,
  normalizationSegments,
  sourceGraphOverflow,
  templateSourceId,
} from "../ast/sourceGraph/graph";
import type { WikitextSourceSegment, WikitextTextSource } from "../ast/sourceGraph/types";
import { isRawExtension } from "./syntax";

interface IncludeTag {
  readonly name: "noinclude" | "includeonly" | "onlyinclude";
  readonly kind: "open" | "close" | "self";
  readonly start: number;
  readonly end: number;
}

/** 过滤先于语法编译。扫描控制标签时直接越过注释和原文扩展，无需另存受保护区间。 */
function* scanTags(source: string): IterableIterator<IncludeTag> {
  const marker = /<!--|<(\/?)([a-zA-Z]+)(?=[\t\n\f\r >]|\/>)/gu;
  const closingTail = /[\t\n\f\r ]*>/uy;
  const closings = new Map<string, RegExp | null>();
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
      yield { name, kind: closing ? "close" : "open", start, end };
      continue;
    }

    if (name !== "noinclude" && name !== "includeonly" && (closing || !isRawExtension(name))) {
      continue;
    }
    if (closing && name === "noinclude") {
      closingTail.lastIndex = marker.lastIndex;
      if (!closingTail.test(source)) continue;
      marker.lastIndex = closingTail.lastIndex;
      yield { name, kind: "close", start, end: marker.lastIndex };
      continue;
    }
    const gt = source.indexOf(">", marker.lastIndex);
    if (gt < 0) break;
    const end = gt + 1;
    marker.lastIndex = end;
    const selfClosing = source[gt - 1] === "/";
    if (name === "noinclude" || name === "includeonly") {
      yield { name, kind: closing ? "close" : selfClosing ? "self" : "open", start, end };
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
}

function hasOnlyInclude(source: string): boolean {
  if (!source.includes("<onlyinclude>") || !source.includes("</onlyinclude>")) return false;
  let opened = false;
  for (const tag of scanTags(source)) {
    if (tag.name !== "onlyinclude") continue;
    if (tag.kind === "open") opened = true;
    else if (opened) return true;
  }
  return false;
}

/** 按源码顺序切换嵌入状态。选区外只寻找 onlyinclude，选区内的 noinclude 到首个闭合处结束。 */
function keptRanges(source: string, maxSegments: number, used: number): WikitextRange[] {
  // 原文为空时保留唯一的插入点。过滤或裁剪后变空只登记删除关系。
  if (!source) return [[0, 0]];
  const only = hasOnlyInclude(source);
  const kept: WikitextRange[] = [];
  // 最后一段可能只剩一个待裁剪的换行。在下一段出现前，暂不把它算入必需片段。
  function keep(start: number, end: number): void {
    if (start >= end) return;
    if (used + kept.length > maxSegments) throw sourceGraphOverflow("segment", maxSegments);
    kept.push([start, end]);
  }
  let state: "outside" | "keep" | "skip" = only ? "outside" : "keep";
  let cursor = 0;
  for (const { name, kind, start, end } of scanTags(source)) {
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
    keep(cursor, start);
    cursor = end;
  }
  if (state === "keep") keep(cursor, source.length);
  const last = kept.at(-1);
  if (last && source[last[1] - 1] === "\n") {
    if (last[1] - last[0] === 1) kept.pop();
    else kept[kept.length - 1] = [last[0], last[1] - 1];
  }
  return kept;
}

/** 原文受模板字节预算约束，解析长度上限只作用于过滤并裁去末尾换行的正文。 */
export function prepareTemplateSource(
  text: string,
  identity: { key: string; revision: string; title: string },
  maxSourceLength: number,
  maxSegments: number,
) {
  const { key, revision, title } = identity;
  const rawId = templateSourceId(key, revision, title);
  const effectiveId = effectiveSourceId(key, revision, title);
  const sources: WikitextTextSource[] = [{ id: rawId, ...identity, role: "template", text }];
  const { source, normalized } = normalizeSource(text, text.length);
  const baseId = normalized ? `normalized-${rawId}` : rawId;
  const segments = normalized ? normalizationSegments(text, rawId, baseId, maxSegments) : [];
  if (normalized) sources.push({ id: baseId, ...identity, role: "normalized", text: source });

  const kept = keptRanges(source, maxSegments, segments.length);
  function add(segment: WikitextSourceSegment): void {
    if (segments.length >= maxSegments) throw sourceGraphOverflow("segment", maxSegments);
    segments.push(segment);
  }
  let length = 0;
  for (const [start, end] of kept) {
    add(copySourceSegment(baseId, effectiveId, end - start, start, length));
    length += end - start;
  }
  // 复制关系按输出顺序登记，其余连续原文各对应一个删除区间。
  let cursor = 0;
  function removeUntil(end: number): void {
    if (cursor < end) {
      add({ kind: "delete", from: { sourceId: baseId, start: cursor, end }, precision: "exact" });
    }
  }
  for (const [start, end] of kept) {
    removeUntil(start);
    cursor = end;
  }
  removeUntil(source.length);

  assertSourceLength(length, maxSourceLength);
  const effective: WikitextTextSource = {
    id: effectiveId,
    ...identity,
    role: "effective",
    text: kept.map(([start, end]) => source.slice(start, end)).join(""),
  };
  sources.push(effective);
  return { source: effective, sources, segments };
}
