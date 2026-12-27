import type { Element, ElementContent, Root, RootContent } from "hast";
import type { WikitextLabels } from "../snapshots/labels";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type {
  WikitextHeadingIdStrategy,
  WikitextHeadingInfo,
  WikitextResolvedPolicy,
} from "../snapshots/render";
import { INLINE_HTML_TAGS } from "../core/html";
import { hasHastClass } from "../snapshots/hast";
import { isExternalHref, isRelativeHref } from "../core/url";
import { headingAnchors } from "./anchors";
import { renderData } from "./metadata";
import { isBlankAscii, trimAscii } from "../core/whitespace";
import { resolveSafeRel } from "./rel";
import {
  REFERENCE_MW_BACKLINK_CLASS,
  REFERENCE_TEXT_CLASS,
  isReferenceSection,
  referenceNoteId,
  referenceSupId,
} from "./references";
import { buildToc } from "./toc";
import type { WikitextTocMode } from "./types";

interface FinalizeOptions {
  readonly policy: WikitextResolvedPolicy;
  readonly labels: WikitextLabels;
  readonly headingIdStrategy: WikitextHeadingIdStrategy;
  readonly authorizedImages: ReadonlySet<string>;
  readonly diagnostics: WikitextDiagnostic[];
  /** 目录模式；`auto` 按标题数阈值生成，`marker` 表示有显式占位。 */
  readonly toc: WikitextTocMode;
  /** 自动目录所需的最少标题数。 */
  readonly tocMinHeadings: number;
  /** 目录列数。 */
  readonly tocColumns: 1 | 2 | 3;
}

export interface FinalizeResult {
  readonly hast: Root;
  readonly headings: readonly WikitextHeadingInfo[];
}

function textContent(node: ElementContent | RootContent): string {
  if (node.type === "text") {
    return node.value;
  }
  if (node.type === "element") {
    return node.children.map((child) => textContent(child)).join("");
  }
  return "";
}

function headingLevel(node: Element): number | undefined {
  const match = /^h([1-6])$/u.exec(node.tagName);
  return match ? Number(match[1]) : undefined;
}

/**
 * 统一决定链接的最终属性：相对地址策略、打开方式与 `rel`。
 * wikitext 链接与插件插入的链接走同一条规则。
 */
function finalizeAnchor(node: Element, options: FinalizeOptions): void {
  const properties = (node.properties ??= {});
  const rawHref = typeof properties.href === "string" ? properties.href : "";
  // 页内片段始终允许：关闭相对链接不应破坏标题、目录与引用回链。
  if (
    rawHref &&
    !rawHref.startsWith("#") &&
    isRelativeHref(rawHref) &&
    !options.policy.allowRelativeLinks
  ) {
    delete properties.href;
  }
  const href = typeof properties.href === "string" ? properties.href : "";
  const target = properties.target;
  if (
    target !== undefined &&
    target !== null &&
    String(target) !== "_blank" &&
    String(target) !== "_self"
  ) {
    delete properties.target;
  }
  if (
    (properties.target === undefined || properties.target === null) &&
    href &&
    isExternalHref(href)
  ) {
    const fallback = options.policy.externalLinkTarget;
    if (fallback) {
      properties.target = fallback;
    } else {
      delete properties.target;
    }
  }
  const rel = resolveSafeRel(properties.rel, { href, target: properties.target });
  if (rel) {
    properties.rel = rel;
  } else {
    delete properties.rel;
  }
}

type ImageOrigin = "resolver" | "source" | "plugin";

/** 按来源区分图片授权：resolver 产物、源码 HTML 与插件产物各有独立开关。 */
function imageOrigin(node: Element): ImageOrigin {
  const metadata = (
    node.data as { wikitext?: { imageSource?: unknown; origin?: unknown } } | undefined
  )?.wikitext;
  if (metadata?.imageSource === "resolver") {
    return "resolver";
  }
  return metadata?.origin === undefined ? "plugin" : "source";
}

function finalizeImage(node: Element, options: FinalizeOptions): { keep: boolean; alt: string } {
  const properties = (node.properties ??= {});
  const src = typeof properties.src === "string" ? properties.src : "";
  const alt = typeof properties.alt === "string" ? properties.alt : "";
  if (!src) {
    return { keep: false, alt };
  }
  const origin = imageOrigin(node);
  const relativeViolation = isRelativeHref(src) && !options.policy.allowRelativeImages;
  const unauthorized =
    origin === "resolver"
      ? !options.authorizedImages.has(src)
      : origin === "source"
        ? !options.policy.allowSourceImages
        : !options.policy.allowPluginImages;
  if (relativeViolation || unauthorized) {
    options.diagnostics.push({
      code: "UNAUTHORIZED_IMAGE",
      stage: "finalize",
      severity: "warning",
      message: relativeViolation
        ? "A relative image source is not allowed by the prepare policy and was removed."
        : origin === "source"
          ? "A source HTML image was removed because allowSourceImages is disabled."
          : origin === "resolver"
            ? "An image resource was not authorized by the prepared resolver and was removed."
            : "A plugin image was removed because allowPluginImages is disabled.",
      rule: "image-policy",
    });
    return { keep: false, alt };
  }
  properties.loading = "lazy";
  properties.decoding = "async";
  return { keep: true, alt };
}

/** 只拆开跨越第一个嵌套链接的包装。引用上标与编号链接必须作为整体移出外链。 */
function splitBeforeLink(
  children: readonly ElementContent[],
): { before: ElementContent[]; after: ElementContent[] } | undefined {
  for (const [index, child] of children.entries()) {
    if (child.type !== "element") continue;
    if (child.tagName === "a" || (child.tagName === "sup" && referenceMeta(child))) {
      return { before: children.slice(0, index), after: children.slice(index) };
    }
    const split = splitBeforeLink(child.children);
    if (!split) continue;
    const before = children.slice(0, index);
    if (split.before.length > 0) before.push({ ...child, children: split.before });
    const after = children.slice(index);
    after[0] = { ...child, children: split.after };
    return { before, after };
  }
  return undefined;
}

/** 目录逐层移出段落与行内包装。保留两侧的格式和来源，标题只生成一个锚点。 */
function liftToc(node: Element, marker: Element): Element[] | undefined {
  const index = node.children.indexOf(marker);
  if (index < 0) return undefined;
  const tag = node.tagName;
  if (
    renderData(node).wikitextHeadingWrapper === true ||
    headingLevel(node) !== undefined ||
    ["table", "thead", "tbody", "tfoot", "tr", "ul", "ol", "dl"].includes(tag)
  ) {
    node.children.splice(index, 1);
    return [marker, node];
  }
  if (tag !== "p" && tag !== "pre" && tag !== "a" && !INLINE_HTML_TAGS.has(tag)) return undefined;
  const result: Element[] = [];
  const wrap = (children: ElementContent[]): void => {
    if (children.some((child) => child.type !== "text" || !isBlankAscii(child.value))) {
      result.push({ ...node, properties: { ...node.properties }, children });
    }
  };
  wrap(node.children.slice(0, index));
  result.push(marker);
  wrap(node.children.slice(index + 1));
  return result;
}

/** 正文与扩展正文各自保留分段，实际目录优先放在第一个输出的扩展标记处。 */
interface TocPositions {
  page?: Element;
  extension?: Element;
}

function finalizeChildren(
  children: readonly ElementContent[],
  options: FinalizeOptions,
  toc: TocPositions,
): ElementContent[] {
  const result: ElementContent[] = [];
  for (const child of children) {
    if (child.type !== "element") {
      result.push(child);
      continue;
    }
    const marker = renderData(child).wikitextToc?.marker;
    if (marker === "explicit" || marker === "extension" || marker === "toc") {
      // 插件可能复制占位。恢复快照时也只留下位置，避免把目录标题当作正文标题。
      const slot = marker === "extension" ? "extension" : "page";
      if (!toc[slot]) {
        toc[slot] = child;
        child.children = [];
        result.push(child);
      }
      continue;
    }
    if (child.tagName === "a") {
      finalizeAnchor(child, options);
    }
    if (child.tagName === "img") {
      const image = finalizeImage(child, options);
      if (!image.keep) {
        if (image.alt) {
          result.push({ type: "text", value: image.alt });
        }
        continue;
      }
    }
    const { page, extension } = toc;
    child.children = finalizeChildren(child.children, options, toc);
    if (child.tagName === "table" && !options.policy.stripTags.includes("tbody")) {
      child.children = wrapTableRows(child.children);
    }
    // 先结束跨过内层链接的外层锚点，避免分段时在目录之后重新打开它。
    const split = child.tagName === "a" ? splitBeforeLink(child.children) : undefined;
    if (split) child.children = split.before;
    const position = (!page && toc.page) || (!extension && toc.extension);
    const lifted = position ? liftToc(child, position) : undefined;
    if (lifted) result.push(...lifted);
    else result.push(child);
    if (split) result.push(...split.after);
  }
  return result;
}

/** 服务端显式输出浏览器会自动插入的行组，以便 React 复用表格节点。 */
function wrapTableRows(children: readonly ElementContent[]): ElementContent[] {
  const result: ElementContent[] = [];
  let body: Element | undefined;
  for (const child of children) {
    if (child.type === "element" && child.tagName === "tr") {
      if (!body) {
        body = { type: "element", tagName: "tbody", properties: {}, children: [] };
        result.push(body);
      }
      body.children.push(child);
    } else if (body && child.type === "text" && /^[\t\n\f\r ]*$/u.test(child.value)) {
      body.children.push(child);
    } else {
      body = undefined;
      result.push(child);
    }
  }
  return result;
}

interface ReferenceMeta {
  readonly number: number;
  readonly group: string;
  readonly occurrence: number;
  /** Cite 1.43 的全局 key；旧快照缺失时回退到条目序号。 */
  readonly key?: number;
  readonly name?: string;
}

function referenceMeta(node: Element): ReferenceMeta | undefined {
  const metadata = (
    node.data as
      | {
          wikitext?: {
            number?: unknown;
            group?: unknown;
            occurrence?: unknown;
            key?: unknown;
            name?: unknown;
          };
        }
      | undefined
  )?.wikitext;
  if (typeof metadata?.number !== "number") {
    return undefined;
  }
  return {
    number: metadata.number,
    group: typeof metadata.group === "string" ? metadata.group : "",
    occurrence: typeof metadata.occurrence === "number" ? metadata.occurrence : 1,
    ...(typeof metadata.key === "number" ? { key: metadata.key } : {}),
    ...(typeof metadata.name === "string" && metadata.name ? { name: metadata.name } : {}),
  };
}

function referenceGroupOf(node: Element): string {
  const value = renderData(node).wikitextReferences;
  return typeof value === "string" ? value : "";
}

function referenceKey(group: string, key: number): string {
  return group + "\u0000" + key;
}

function isReferenceText(node: ElementContent): boolean {
  return (
    node.type === "element" && node.tagName === "span" && hasHastClass(node, REFERENCE_TEXT_CLASS)
  );
}

function isReferenceBacklink(node: ElementContent): boolean {
  if (node.type !== "element") {
    return false;
  }
  return renderData(node).wikitextReferenceBacklink === true;
}

function referenceHref(node: Element): string | undefined {
  const id = node.properties?.id;
  return typeof id === "string" ? `#${id}` : undefined;
}

function padOccurrence(index: number, count: number): string {
  const width = String(count).length;
  return String(index).padStart(width, "0");
}

/** 按 Cite 1.43 结构生成引用条目回链；单个使用 `↑`，多个使用 `1.0`、`1.1`。 */
function backlinkSpan(
  sups: readonly Element[],
  number: number,
  labels: FinalizeOptions["labels"],
): Element {
  const links: Element[] = sups.map((sup, index) => {
    const href = referenceHref(sup) ?? "#";
    const label = sups.length === 1 ? "↑" : `${number}.${padOccurrence(index, sups.length)}`;
    return {
      type: "element",
      tagName: "a",
      properties: {
        href,
        role: "doc-backlink",
        ariaLabel:
          sups.length === 1
            ? "↑ " + labels.reference + " " + number
            : labels.reference + " " + label,
      },
      children: [{ type: "text", value: label }],
    };
  });
  if (sups.length === 1 && links[0]) {
    return {
      type: "element",
      tagName: "span",
      properties: { className: [REFERENCE_MW_BACKLINK_CLASS] },
      children: [links[0]],
      data: { wikitextReferenceBacklink: true },
    };
  }
  const children: ElementContent[] = [{ type: "text", value: "↑ " }];
  for (const link of links) {
    children.push({
      type: "element",
      tagName: "sup",
      properties: {},
      children: [link],
    });
    children.push({ type: "text", value: " " });
  }
  if (children.length > 1 && children[children.length - 1]?.type === "text") {
    children.pop();
  }
  return {
    type: "element",
    tagName: "span",
    properties: { className: [REFERENCE_MW_BACKLINK_CLASS] },
    children,
    data: { wikitextReferenceBacklink: true },
  };
}

/** 在清洗之后写入引用 id 与回链，避免 id 进入清洗白名单。 */
function finalizeReferences(root: Root, labels: FinalizeOptions["labels"]): void {
  const occurrences = new Map<string, Element[]>();
  const legacyOccurrences = new Map<string, Element[]>();
  const collectOccurrences = (node: RootContent): void => {
    if (node.type !== "element") {
      return;
    }
    const meta = node.tagName === "sup" ? referenceMeta(node) : undefined;
    if (meta) {
      const anchor = {
        key: meta.key ?? meta.number,
        ...(meta.name ? { name: meta.name } : {}),
      };
      node.properties = {
        ...node.properties,
        id: referenceSupId(anchor, meta.occurrence),
      };
      const link = node.children.find(
        (child): child is Element =>
          child.type === "element" &&
          child.tagName === "a" &&
          renderData(child).wikitextReferenceLink === true,
      );
      if (link) {
        link.properties = { ...link.properties, href: `#${referenceNoteId(anchor)}` };
      }
      const key = referenceKey(meta.group, meta.key ?? meta.number);
      const list = occurrences.get(key) ?? [];
      list.push(node);
      occurrences.set(key, list);
      const legacyKey = referenceKey(meta.group, meta.number);
      const legacyList = legacyOccurrences.get(legacyKey) ?? [];
      legacyList.push(node);
      legacyOccurrences.set(legacyKey, legacyList);
    }
    for (const child of node.children) {
      collectOccurrences(child);
    }
  };
  for (const child of root.children) {
    collectOccurrences(child);
  }

  const assignNotes = (
    node: RootContent,
    inheritedGroup: string,
    inReferenceSection: boolean,
  ): void => {
    if (node.type !== "element") {
      return;
    }
    const section = isReferenceSection(node);
    const group = section ? referenceGroupOf(node) : inheritedGroup;
    if (
      (inReferenceSection || section) &&
      node.tagName === "ol" &&
      renderData(node).wikitextReferenceList === true
    ) {
      let note = 0;
      for (const child of node.children) {
        if (child.type !== "element" || child.tagName !== "li") {
          continue;
        }
        if (
          (child.data as { wikitext?: { type?: string } } | undefined)?.wikitext?.type ===
          "reference-continuation"
        ) {
          const metadata = child.data as { wikitext?: { name?: string } } | undefined;
          if (metadata?.wikitext?.name) {
            child.properties.id = referenceNoteId({ name: metadata.wikitext.name });
          }
          continue;
        }
        note++;
        const itemMeta = referenceMeta(child);
        const sups =
          (itemMeta?.key !== undefined
            ? occurrences.get(referenceKey(group, itemMeta.key))
            : legacyOccurrences.get(referenceKey(group, note))) ?? [];
        const first = sups[0] ? referenceMeta(sups[0]) : undefined;
        const anchor = {
          key: itemMeta?.key ?? first?.key ?? note,
          ...((itemMeta?.name ?? first?.name) ? { name: itemMeta?.name ?? first?.name } : {}),
        };
        child.properties = { ...child.properties, id: referenceNoteId(anchor) };
        // 恢复快照时 HAST 已带回链；连同其后的分隔空格一起移除，避免重复。
        const content: ElementContent[] = [];
        for (let index = 0; index < child.children.length; index++) {
          const item = child.children[index]!;
          if (isReferenceBacklink(item)) {
            const next = child.children[index + 1];
            if (next?.type === "text" && next.value.trim() === "") {
              index++;
            }
            continue;
          }
          content.push(item);
        }
        // 目录已移出行内容器。脚注只含目录时也不能再把它包回 span。
        const needsWrapper =
          content.length > 0 &&
          !content.some(
            (item) =>
              isReferenceText(item) ||
              (item.type === "element" &&
                (renderData(item).wikitextToc || hasHastClass(item, "mw-ext-cite-error"))),
          );
        const textChildren = needsWrapper
          ? [
              {
                type: "element" as const,
                tagName: "span",
                properties: { className: [REFERENCE_TEXT_CLASS] },
                children: content,
              },
            ]
          : content;
        const backlinks = backlinkSpan(sups, note, labels);
        child.children = [backlinks, { type: "text", value: " " }, ...textChildren];
      }
      return;
    }
    for (const child of node.children) {
      assignNotes(child, group, inReferenceSection || section);
    }
  };
  for (const child of root.children) {
    assignNotes(child, "", false);
  }
}

function clearHeadingAnchors(node: Element): void {
  // 恢复快照时先移除上一轮生成的备用锚点，再按当前标题重建。
  node.children = node.children.filter(
    (child) =>
      child.type !== "element" ||
      (child.data as { wikitextHeadingFallback?: boolean } | undefined)?.wikitextHeadingFallback !==
        true,
  );
  if (node.properties) {
    delete node.properties.id;
  }
}

function collectHeadings(root: Root, strategy: WikitextHeadingIdStrategy) {
  const headings: WikitextHeadingInfo[] = [];
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  let firstHeadingBlock: RootContent | undefined;

  const uniqueId = (base: string): string => {
    // MediaWiki 的 PHP strtolower 只折叠 ASCII 大小写。
    const key = base.replace(/[A-Z]/gu, (character) => character.toLowerCase());
    let id = base;
    if (used.has(key)) {
      let suffix = nextSuffix.get(key) ?? 2;
      while (used.has(`${key}_${suffix}`)) {
        suffix++;
      }
      nextSuffix.set(key, suffix + 1);
      id = `${base}_${suffix}`;
      used.add(`${key}_${suffix}`);
    } else {
      used.add(key);
    }
    return id;
  };

  const visit = (node: RootContent | ElementContent): void => {
    if (node.type !== "element") {
      return;
    }
    const level = headingLevel(node);
    if (level !== undefined) {
      const section = headings.length + 1;
      const meta = (node.data as { wikitext?: { id?: string } } | undefined)?.wikitext;
      const nodeId = meta?.id ?? `heading-${section}`;
      clearHeadingAnchors(node);
      const text = trimAscii(textContent(node));
      if (strategy === "none") {
        headings.push({ nodeId, level, text });
      } else {
        const anchors = headingAnchors(text);
        const id = uniqueId(anchors.id || `section-${section}`);
        node.properties = { ...node.properties, id };
        if (anchors.fallback !== undefined) {
          node.children.unshift({
            type: "element",
            tagName: "span",
            properties: { id: uniqueId(anchors.fallback) },
            children: [],
            data: { wikitextHeadingFallback: true },
          });
        }
        headings.push({ nodeId, level, text, id });
      }
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  for (const child of root.children) {
    visit(child);
    if (headings.length > 0) firstHeadingBlock ??= child;
  }
  return { headings, firstHeadingBlock };
}

/** 恢复快照时沿用已生成目录的列数。显式位置若未进入正文（如隐藏的图片说明），不补自动目录。 */
function sectionToc(
  marker: Element | undefined,
  headings: readonly WikitextHeadingInfo[],
  options: FinalizeOptions,
): Element | undefined {
  const stored = marker && renderData(marker).wikitextToc;
  if (stored?.marker === "toc") {
    const columns = stored.columns;
    return buildToc(headings, options.labels, columns === 2 || columns === 3 ? columns : 1);
  }
  if (
    options.toc === "none" ||
    (options.toc === "marker" && !marker) ||
    (options.toc === "auto" && headings.length < options.tocMinHeadings)
  ) {
    return undefined;
  }
  return buildToc(headings, options.labels, options.tocColumns);
}

/** 包装正文标题并替换目录占位。自动目录放在包含首个标题的顶层块之前。 */
function finalizeSections(
  root: Root,
  positions: TocPositions,
  options: FinalizeOptions,
): WikitextHeadingInfo[] {
  const marker = positions.extension ?? positions.page;
  const { headings, firstHeadingBlock } = collectHeadings(root, options.headingIdStrategy);
  const toc = sectionToc(marker, headings, options);
  const wrap = (children: RootContent[], inHeadingWrapper = false): RootContent[] => {
    const result: RootContent[] = [];
    for (const node of children) {
      if (node === positions.page || node === positions.extension) {
        if (node === marker && toc) result.push(toc);
        continue;
      }
      if (node.type !== "element") {
        result.push(node);
        continue;
      }
      const level = headingLevel(node);
      node.children = wrap(
        node.children,
        renderData(node).wikitextHeadingWrapper === true,
      ) as ElementContent[];
      if (node === firstHeadingBlock && !marker && toc) {
        result.push(toc);
      }
      if (level === undefined || inHeadingWrapper) {
        result.push(node);
      } else {
        result.push({
          type: "element",
          tagName: "div",
          properties: { className: ["mw-heading", `mw-heading${level}`] },
          children: [node],
          data: { wikitextHeadingWrapper: true },
        });
      }
    }
    return result;
  };
  root.children = wrap(root.children);
  return headings;
}

/** 分类底栏的 id 在清洗后写入；`data-mw` 是源码无法注入的内部标记。 */
function finalizeCategories(root: Root): void {
  const visit = (node: RootContent): void => {
    if (node.type !== "element") {
      return;
    }
    if (
      node.tagName === "div" &&
      hasHastClass(node, "catlinks") &&
      node.properties?.dataMw === "interface"
    ) {
      node.properties = { ...node.properties, id: "catlinks" };
      const inner = node.children.find(
        (child): child is Element =>
          child.type === "element" &&
          child.tagName === "div" &&
          hasHastClass(child, "mw-normal-catlinks"),
      );
      if (inner) {
        inner.properties = { ...inner.properties, id: "mw-normal-catlinks" };
      }
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  for (const child of root.children) {
    visit(child);
  }
}

/**
 * 完成最终整理：链接与图片策略、引用 id、标题锚点以及目录。
 * 这是最终 HAST 的唯一整理点。
 */
export function finalizeHast(root: Root, options: FinalizeOptions): FinalizeResult {
  const toc: TocPositions = {};
  root.children = finalizeChildren(root.children as ElementContent[], options, toc);
  finalizeReferences(root, options.labels);
  finalizeCategories(root);
  const headings = finalizeSections(root, toc, options);
  return { hast: root, headings };
}
