import type { WikitextRange } from "../core/source/types";
import { assertSourceLength, normalizeSource } from "../core/source/normalize";
import {
  copySourceSegment,
  effectiveSourceId,
  normalizationSegments,
  sourceGraphOverflow,
  templateSourceId,
} from "../core/source/graph";
import type { WikitextSourceSegment, WikitextTextSource } from "../core/source/types";
import { createTagScanner, protectsExpansion, type ScannedTag } from "../lexical/tags";

interface IncludeTag {
  readonly kind: "open" | "close" | "remove";
  readonly start: number;
  readonly end: number;
}

type ReadTag = ReturnType<typeof createTagScanner>;

/** 可展开的扩展正文有独立的结束位置。内部残缺标记不能遮蔽容器后的控制标签。 */
function* scanTags(
  source: string,
  readTag: ReadTag,
  selected?: () => boolean,
): IterableIterator<IncludeTag> {
  const stack: ScannedTag[] = [];
  let end = source.length;
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf("<", cursor);
    if (start < 0) break;
    if (start >= end) {
      cursor = stack.pop()!.stop;
      end = stack.at(-1)?.innerEnd ?? source.length;
      continue;
    }
    const tag = readTag(start, end, selected?.());
    if (tag === undefined || typeof tag === "number") {
      cursor = tag ?? start + 1;
      continue;
    }
    cursor = tag.stop;
    if (tag.name === "onlyinclude") {
      yield { kind: tag.closing ? "close" : "open", start, end: cursor };
    } else if (tag.mode === "hidden" || tag.mode === "include") {
      // includeonly 只移除标记本身。noinclude 连同正文跳过，内部注释不改变闭合位置。
      yield { kind: "remove", start, end: cursor };
    } else if (!protectsExpansion(tag.mode) && tag.after < tag.innerEnd) {
      stack.push(tag);
      cursor = tag.after;
      end = tag.innerEnd;
    }
  }
}

function hasOnlyInclude(source: string, readTag: ReadTag): boolean {
  if (!source.includes("<onlyinclude>") || !source.includes("</onlyinclude>")) return false;
  let opened = false;
  for (const tag of scanTags(source, readTag)) {
    if (tag.kind === "open") opened = true;
    else if (tag.kind === "close" && opened) return true;
  }
  return false;
}

/** 按源码顺序切换嵌入状态。选区外只寻找 onlyinclude，选区内的 noinclude 到首个闭合处结束。 */
function keptRanges(
  source: string,
  maxSegments: number,
  used: number,
  extensions: ReadonlySet<string>,
): WikitextRange[] {
  // 原文为空时保留唯一的插入点。过滤或裁剪后变空只登记删除关系。
  if (!source) return [[0, 0]];
  const readTag = createTagScanner(source, extensions, "transclusion");
  const only = hasOnlyInclude(source, readTag);
  const kept: WikitextRange[] = [];
  // 最后一段可能只剩一个待裁剪的换行。在下一段出现前，暂不把它算入必需片段。
  function keep(start: number, end: number): void {
    if (start >= end) return;
    if (used + kept.length > maxSegments) throw sourceGraphOverflow("segment", maxSegments);
    kept.push([start, end]);
  }
  let selected = !only;
  let cursor = 0;
  for (const { kind, start, end } of scanTags(source, readTag, () => selected)) {
    if (!selected) {
      if (kind === "open") {
        selected = true;
        cursor = end;
      }
      continue;
    }
    if (kind === "open" || (kind === "close" && !only)) continue;
    if (kind === "close") selected = false;
    keep(cursor, start);
    cursor = end;
  }
  if (selected) keep(cursor, source.length);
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
  extensions: ReadonlySet<string>,
) {
  const { key, revision, title } = identity;
  const rawId = templateSourceId(key, revision, title);
  const effectiveId = effectiveSourceId(key, revision, title);
  const sources: WikitextTextSource[] = [{ id: rawId, ...identity, role: "template", text }];
  const { source, normalized } = normalizeSource(text, text.length);
  const baseId = normalized ? `normalized-${rawId}` : rawId;
  const segments = normalized ? normalizationSegments(text, rawId, baseId, maxSegments) : [];
  if (normalized) sources.push({ id: baseId, ...identity, role: "normalized", text: source });

  const kept = keptRanges(source, maxSegments, segments.length, extensions);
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
