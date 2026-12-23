import type { Element, ElementContent, Properties } from "hast";
import {
  isWikitextParentNode,
  type WikitextBehaviorSwitch,
  type WikitextCategory,
  type WikitextFile,
  type WikitextHtmlElement,
  type WikitextLink,
  type WikitextNode,
} from "../ast/model";
import { getFileParameters } from "../ast/helpers";
import { fileLayoutIsBlock } from "../ast/file-options";
import {
  classNames,
  element,
  LINK_STATE,
  mark,
  preElement,
  REFERENCE_STATE,
  reportDegrade,
  sourceOf,
  sourceProperties,
  textNode,
  TOC_STATE,
  unknownElement,
  type BuildContext,
  type LinkState,
  type ReferenceState,
} from "./primitives";
import { extensionElement } from "./extensions";
import { referenceElement, referenceList, remainingReferences } from "./cite";
import { fragmentHref, headingAnchors } from "./anchors";
import { isReferenceSection } from "./references";
import { applyTableLayout } from "./tableLayout";
import { clampDimension, sanitizeHref, sanitizeImageUrl } from "./sanitize";
import { decodeLinkTarget, isExternalHref } from "../shared/url";
import { isBlankAscii } from "../shared/whitespace";
import { BLOCK_HTML_TAGS } from "../shared/html-tags";
import {
  referencePrefix,
  referenceSpacing,
  type ReferenceSpacing,
} from "../shared/referenceSpacing";
import { RENDER_MAX_HAST_NODES } from "../ast/limits";
import type {
  WikitextHastData,
  WikitextHastHandler,
  WikitextLinkRequest,
  WikitextResolvedLink,
  WikitextToHastInput,
  WikitextToHastResult,
  WikitextTocMode,
} from "./types";

const OPAQUE_SYMBOL_TYPES = new Set(["template", "parserFunction", "argument", "reference"]);

/** 一次预扫描得到的分类、目录与行为开关。 */
interface SymbolScan {
  readonly categories: WikitextCategory[];
  readonly toc: WikitextBehaviorSwitch | undefined;
  readonly notoc: boolean;
  readonly forcetoc: boolean;
}

function scanSymbols(root: WikitextNode): SymbolScan {
  const categories: WikitextCategory[] = [];
  let toc: WikitextBehaviorSwitch | undefined;
  let notoc = false;
  let forcetoc = false;
  const visit = (node: WikitextNode): void => {
    if (
      OPAQUE_SYMBOL_TYPES.has(node.type) ||
      (node.type === "extension" && node.name === "references")
    ) {
      return;
    }
    if (node.type === "category") {
      if (node.target.trim()) {
        categories.push(node);
      }
      return;
    }
    if (node.type === "behaviorSwitch") {
      const name = node.name.toLowerCase();
      if (name === "toc") toc ??= node;
      notoc ||= name === "notoc";
      forcetoc ||= name === "forcetoc";
      return;
    }
    if (isWikitextParentNode(node)) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  visit(root);
  return { categories, toc, notoc, forcetoc };
}

/** 显式 `__TOC__` 的占位；放置位置与阈值由 finalize 统一决定。 */
function tocPlaceholder(): Element {
  return { ...element("div", {}, []), data: { wikitextToc: { marker: "explicit" } } };
}

function isIgnorableInline(node: WikitextNode): boolean {
  return (
    node.type === "category" ||
    node.type === "behaviorSwitch" ||
    node.type === "comment" ||
    (node.type === "text" && node.value.trim() === "")
  );
}

/** MediaWiki 标题文本中等价于空白的字符：下划线、各类空格与行分隔符。 */
const TITLE_SPACES = /[ _\u00A0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu;

/**
 * 把 wikitext 目标转成 MediaWiki 的标题显示文本：下划线与连续空白折叠为单个空格，
 * 去掉前导冒号与 bidi 覆盖字符，首字母大写。命名空间别名的规范化依赖站点配置，这里不做。
 */
function titleText(target: string): string {
  const text = target
    .replace(/[\u200E\u200F\u202A-\u202E]+/gu, "")
    .replace(TITLE_SPACES, " ")
    .trim()
    .replace(/^:/u, "")
    .trim();
  const first = text.codePointAt(0);
  if (first === undefined) {
    return "";
  }
  const head = String.fromCodePoint(first);
  return head.toUpperCase() + text.slice(head.length);
}

function categoryTitle(target: string): string {
  return target.replace(/^:/u, "").trim();
}

function categoryName(target: string): string {
  const title = categoryTitle(target);
  const colon = title.indexOf(":");
  const name = colon >= 0 ? title.slice(colon + 1) : title;
  return titleText(name || title);
}

function categoriesFooter(
  context: BuildContext,
  categories: readonly WikitextCategory[],
): Element | undefined {
  if (categories.length === 0) {
    return undefined;
  }
  const labelHref = resolveInternalHref(
    context,
    categories[0]!,
    "Special:Categories",
    "Special:Categories",
  );
  const label = element(
    labelHref ? "a" : "span",
    {
      title: "Special:Categories",
      ...(labelHref ? { href: labelHref } : {}),
    },
    [textNode(context.labels.categories)],
  );
  return element(
    "div",
    {
      id: "catlinks",
      className: ["catlinks"],
      role: "navigation",
      dataMw: "interface",
    },
    [
      element(
        "div",
        {
          id: "mw-normal-catlinks",
          className: ["mw-normal-catlinks"],
        },
        [
          label,
          textNode(": "),
          element(
            "ul",
            { role: "list" },
            categories.map((category) => {
              const target = categoryTitle(category.target);
              const href = resolveInternalHref(context, category, target, target);
              return element("li", {}, [
                element(
                  href ? "a" : "span",
                  {
                    title: titleText(target),
                    ...(href ? { href } : {}),
                  },
                  [textNode(categoryName(category.target))],
                  category,
                ),
              ]);
            }),
          ),
        ],
      ),
    ],
  );
}

function paragraphElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "paragraph" }>,
  leadingBlank?: ElementContent[],
): ElementContent | ElementContent[] | null {
  let content = node.children;
  if (leadingBlank !== undefined) {
    let leading = true;
    content = content.filter((child) => {
      if (
        leading &&
        (child.type === "lineBreak" || (child.type === "text" && isBlankAscii(child.value)))
      ) {
        return false;
      }
      if (!isIgnorableInline(child)) {
        leading = false;
      }
      return true;
    });
  }
  const converted = [...(leadingBlank ?? []), ...convertChildren(context, content)];
  return splitParagraphContent(converted, node, {});
}

/** 在引用区等块级内容处分段，保留段落属性与来源，避免生成 <p><div>。 */
function splitParagraphContent(
  converted: readonly ElementContent[],
  node: WikitextNode,
  properties: Properties,
): Element[] {
  const paragraphs: Element[] = [];
  let inline: ElementContent[] = [];
  const flush = (): void => {
    if (inline.some((child) => child.type !== "text" || !isBlankAscii(child.value))) {
      paragraphs.push(element("p", { ...properties }, inline, node));
    }
    inline = [];
  };
  // 还原为正文的列表项可能含同行块级 HTML。普通段落里的目录占位需保留至 finalize。
  const listLine =
    node.type === "listItem" ||
    node.type === "definitionTerm" ||
    node.type === "definitionDescription";
  for (const child of converted) {
    if (breaksParagraph(child, listLine)) {
      flush();
      paragraphs.push(child);
    } else {
      inline.push(child);
    }
  }
  flush();
  return paragraphs;
}

function breaksParagraph(child: ElementContent, listLine = false): child is Element {
  return (
    child.type === "element" &&
    (child.tagName === "p" ||
      (listLine && (BLOCK_HTML_TAGS.has(child.tagName) || child.tagName === "hr")) ||
      containsReferenceList(child))
  );
}

/** 行内容器可以包住引用列表；其外层段落同样需要在这里断开。 */
function containsReferenceList(node: ElementContent): boolean {
  return (
    node.type === "element" &&
    (isReferenceSection(node) || node.children.some(containsReferenceList))
  );
}

/** 只有实际输出引用区的行退出缩进块。空列表留下的空白可以延续缩进块，不能开启它。 */
function preformattedElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "preformatted" }>,
  trailing?: ReferenceSpacing,
): Element[] {
  const children = convertChildren(context, node.children);
  const pre = (content: ElementContent[]) =>
    preElement(context, { dataNodeId: node.id }, content, node);
  const blocks: Element[] = [];
  let start = 0;
  let line = 0;
  let blankLines = 0;
  const flushBlanks = (): void => {
    for (let count = 2; count <= blankLines; count += 2) {
      blocks.push(element("p", {}, [element("br", {}, [])]));
    }
    blankLines = 0;
  };
  let visible = false;
  let block = false;
  for (let index = 0; index <= children.length; index++) {
    const child = children[index];
    if (child && child.type !== "text") {
      block ||= breaksParagraph(child);
      visible = true;
      continue;
    }
    if (child) {
      const meta = (child.data as WikitextHastData | undefined)?.wikitext;
      // 只按缩进语法生成的换行分行。原文标签和实体表示的空白仍是内容。
      if (child.value !== "\n" || !meta?.generated) {
        visible ||=
          line > start ||
          !meta?.origin ||
          !isBlankAscii(child.value) ||
          !isBlankAscii(sourceOf(context, meta));
        continue;
      }
    }
    if (visible && blankLines) flushBlanks();
    if (block) {
      if (line > start) blocks.push(pre(children.slice(start, line)));
      blocks.push(...splitParagraphContent(children.slice(line, index), node, {}));
      start = index + 1;
    } else if (child && line === start && !visible) {
      start = index + 1;
      blankLines++;
    }
    line = index + 1;
    visible = false;
    block = false;
  }
  if (start < children.length) blocks.push(pre(start === 0 ? children : children.slice(start)));
  if (trailing) trailing.blankLinesAfter += blankLines;
  else flushBlanks();
  return blocks;
}

function convertChildren(context: BuildContext, nodes: readonly WikitextNode[]): ElementContent[] {
  const result: ElementContent[] = [];
  let gap: ReferenceSpacing | undefined;
  let blank: ElementContent[] = [];
  const flushBlank = (): void => {
    if (blank.length > 0) {
      result.push(element("p", {}, blank));
      blank = [];
    }
  };
  const blankLine = (state: ReferenceSpacing): void => {
    if (state.pending !== "none") {
      if (state.pending === "break") {
        flushBlank();
      }
      blank.push(element("br", {}, []));
      state.paragraphOpen = true;
      state.pending = "none";
    } else {
      state.pending = state.paragraphOpen ? "break" : "open";
    }
  };
  const addBlankLines = (state: ReferenceSpacing, lines: number): void => {
    // 足够触发固定 HAST 预算后停止，避免插件数据带来无界循环。
    const count = Math.min(lines, RENDER_MAX_HAST_NODES * 2);
    for (let index = 0; index < count; index++) blankLine(state);
  };
  for (const child of nodes) {
    const spacing =
      child.type === "paragraph" || (child.type === "extension" && child.name === "references")
        ? referenceSpacing(child)
        : undefined;
    if (gap && !spacing && isBlankParagraph(child)) {
      // 这些换行按“列表有输出”生成，改用空列表合并后的空行状态。
      continue;
    }
    let leadingBlank: ElementContent[] | undefined;
    if (gap && !spacing && !isIgnorableInline(child)) {
      if (child.type === "paragraph" && !gap.endsAtBlock) {
        if (gap.pending === "break") {
          flushBlank();
        }
        leadingBlank = blank;
        blank = [];
      } else {
        flushBlank();
      }
      gap = undefined;
    }
    const trailing = child.type === "preformatted" ? referenceSpacing(child) : undefined;
    const converted = convert(context, child, leadingBlank, trailing);
    if (spacing) {
      const empty = converted === null || (Array.isArray(converted) && converted.length === 0);
      if (empty) {
        gap ??= spacing;
        gap.endsAtBlock = spacing.endsAtBlock;
        addBlankLines(gap, 1 + spacing.blankLinesAfter);
        continue;
      }
      flushBlank();
      gap = undefined;
    }
    if (Array.isArray(converted)) {
      result.push(...converted);
    } else if (converted) {
      result.push(converted);
    }
    if (trailing && trailing.blankLinesAfter > 0) {
      gap = trailing;
      addBlankLines(gap, trailing.blankLinesAfter);
    }
  }
  flushBlank();
  return result;
}

function isBlankParagraph(node: WikitextNode): boolean {
  return (
    node.type === "paragraph" &&
    node.children.every(
      (child) =>
        child.type === "lineBreak" ||
        child.type === "comment" ||
        (child.type === "behaviorSwitch" && child.name.toLowerCase() !== "toc") ||
        (child.type === "text" && isBlankAscii(child.value)),
    )
  );
}

function isEmptyLabel(children: readonly ElementContent[]): boolean {
  return children.every((child) => {
    if (child.type !== "text") return false;
    if (child.value !== "") return isBlankAscii(child.value);
    // linkLabel 生成的显式空标签不占用外链序号。
    return !(child.data as WikitextHastData | undefined)?.wikitext?.origin;
  });
}

/** 语义子树的可见纯文本；用于图片 alt 等只需要文本的场景。 */
function semanticText(nodes: readonly WikitextNode[]): string {
  return nodes
    .map((node) =>
      node.type === "text"
        ? node.value
        : node.type === "code"
          ? node.value
          : isWikitextParentNode(node)
            ? semanticText(node.children)
            : "",
    )
    .join("")
    .trim();
}

function internalLinkTitle(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "link" }>,
): string {
  const page = node.page ?? context.document.meta.pageName ?? node.target;
  return titleText(page);
}

/** 为分类、文件说明页与重定向构造一个只用于 resolver 的链接描述节点。 */
function auxiliaryLinkNode(
  node: WikitextNode,
  target: string,
  page?: string,
  fragment?: string,
  kind: WikitextLink["kind"] = "internal",
): WikitextLink {
  return {
    type: "link",
    id: node.id,
    kind,
    target,
    ...(page === undefined ? {} : { page }),
    ...(fragment === undefined ? {} : { fragment }),
    children: [],
    ...(node.origin ? { origin: node.origin } : {}),
  };
}

/**
 * 按 resolver 空值规则得到最终地址：`undefined` 使用调用方给的默认地址，
 * `null` 或缺少 `href` 表示关闭导航；返回的地址仍会清洗。
 */
function resolvedHref(
  context: BuildContext,
  resolved: WikitextResolvedLink | null | undefined,
  fallback: string | null,
): string | null {
  const value =
    resolved === null ? null : resolved === undefined ? fallback : (resolved.href ?? null);
  return value === null
    ? null
    : sanitizeHref(value, {
        allowRelative: value.startsWith("#") || context.policy.allowRelativeLinks,
      });
}

/** 通过 `resolveLink` 解析内部目标；没有可用地址时返回 null。 */
function resolveInternalHref(
  context: BuildContext,
  node: WikitextNode,
  target: string,
  page?: string,
  fragment?: string,
): string | null {
  if (!context.resolveLink) {
    return null;
  }
  const resolved = context.resolveLink(
    {
      kind: "internal",
      target,
      ...(page === undefined ? {} : { page }),
      ...(fragment === undefined ? {} : { fragment }),
    },
    {
      document: context.document,
      ast: context.ast,
      node: auxiliaryLinkNode(node, target, page, fragment),
    },
  );
  return resolvedHref(context, resolved, null);
}

/**
 * MediaWiki 自链接：目标页与当前页面名等价时不生成导航地址。
 * 带片段时改为页内片段链接；`Special:` 命名空间始终按普通链接处理。
 */
function isNamedSelfLink(context: BuildContext, node: WikitextLink): boolean {
  const pageName = context.document.meta.pageName;
  const page = node.page ?? node.target;
  return (
    node.kind === "internal" &&
    pageName !== undefined &&
    page !== "" &&
    !/^:?special:/iu.test(page.trim()) &&
    titleText(page) === titleText(pageName)
  );
}

function linkElement(context: BuildContext, node: WikitextLink): Element {
  const self = isNamedSelfLink(context, node);
  const resolved = self
    ? undefined
    : context.resolveLink?.(
        {
          kind: node.kind,
          target: node.target,
          ...(node.page === undefined ? {} : { page: node.page }),
          ...(node.fragment === undefined ? {} : { fragment: node.fragment }),
        },
        { document: context.document, ast: context.ast, node },
      );
  // 省略页名时，宿主仍可指定路由或关闭导航。只有 undefined 才使用本地片段。
  const localFragment =
    node.kind === "internal" && node.page === undefined && node.fragment !== undefined;
  if (self || (localFragment && resolved === undefined)) {
    const properties: Properties =
      node.fragment === undefined
        ? { className: classNames("mw-selflink", "selflink"), dataNodeId: node.id }
        : {
            className: ["mw-selflink-fragment"],
            href: fragmentHref(headingAnchors(decodeLinkTarget(node.fragment)).id),
            dataNodeId: node.id,
          };
    return element("a", properties, convertChildren(context, node.children), node);
  }
  const href = resolvedHref(context, resolved, node.kind === "internal" ? null : node.target);

  let children =
    resolved && resolved.label !== undefined
      ? [textNode(resolved.label)]
      : convertChildren(context, node.children);

  let autonumber = false;
  if (node.kind === "external" && isEmptyLabel(children)) {
    if (href !== null) {
      const number = context[LINK_STATE].nextAutonumber++;
      children = [textNode(`[${number}]`)];
      autonumber = true;
    } else {
      children = [textNode(node.target)];
    }
  }

  const missing = node.kind === "internal" && resolved?.exists === false;
  const internalTitle = missing
    ? `${internalLinkTitle(context, node)} ${context.labels.pageDoesNotExist}`
    : internalLinkTitle(context, node);

  if (href !== null) {
    const className =
      node.kind === "internal"
        ? classNames(...(missing ? ["new"] : []))
        : classNames(
            "external",
            autonumber ? "autonumber" : node.kind === "bareExternal" ? "free" : "text",
          );
    // rel 与默认 target 由 finalize 统一处理；这里只保留 resolver 明确要求的打开方式。
    const properties: Properties = {
      ...(className.length > 0 ? { className } : {}),
      href,
      dataNodeId: node.id,
      ...(node.kind === "internal" ? { title: internalTitle } : {}),
      ...(resolved?.target ? { target: resolved.target } : {}),
    };
    return element("a", properties, children, node);
  }

  const unsafeExternal = node.kind !== "internal" && resolved === undefined;
  return element(
    "span",
    {
      className: unsafeExternal
        ? classNames("wikitext-link", "wikitext-link--blocked")
        : classNames("wikitext-link", ...(missing ? ["new"] : [])),
      title: unsafeExternal
        ? context.labels.blockedLink
        : node.kind === "internal"
          ? internalTitle
          : node.target,
      dataNodeId: node.id,
    },
    children,
    node,
  );
}

/** MediaWiki 1.43 新媒体 DOM 的 RDFa 类型。 */
function fileTypeof(format: string | undefined): string {
  switch (format) {
    case "thumbnail":
    case "manualthumb":
      return "mw:File/Thumb";
    case "framed":
      return "mw:File/Frame";
    case "frameless":
      return "mw:File/Frameless";
    default:
      return "mw:File";
  }
}

/** `link=` 值的 MediaWiki 语义：空值不链接，URL 视为外链，其余按内部标题解析。 */
type FileLinkTarget =
  | { readonly kind: "none" }
  | { readonly kind: "external"; readonly url: string }
  | {
      readonly kind: "internal";
      readonly target: string;
      readonly page?: string;
      readonly fragment?: string;
    };

/** 按 MediaWiki 的 `parseLinkParameter` 分类；`undefined` 表示目标无效，回退说明页链接。 */
function parseFileLinkTarget(value: string): FileLinkTarget | undefined {
  if (value === "") {
    return { kind: "none" };
  }
  if (value.startsWith("//") || isExternalHref(value)) {
    return { kind: "external", url: value };
  }
  const target = decodeLinkTarget(value).replace(/^:/u, "");
  const hash = target.indexOf("#");
  const page = hash < 0 ? target : target.slice(0, hash);
  const fragment = hash < 0 ? "" : target.slice(hash + 1);
  if (!page && !fragment) {
    return undefined;
  }
  return {
    kind: "internal",
    target,
    ...(page ? { page } : {}),
    ...(fragment ? { fragment } : {}),
  };
}

interface FileLinkAnchor {
  readonly href: string;
  readonly title?: string;
  readonly target?: "_blank" | "_self";
  /** 说明页链接带 `mw-file-description`；`link=` 参数链接不带。 */
  readonly description?: boolean;
}

/** 把图片或占位内容包进文件链接锚点。 */
function fileLinkElement(anchor: FileLinkAnchor, body: ElementContent): Element {
  return element(
    "a",
    {
      ...(anchor.description ? { className: ["mw-file-description"] } : {}),
      href: anchor.href,
      ...(anchor.title === undefined ? {} : { title: anchor.title }),
      ...(anchor.target === undefined ? {} : { target: anchor.target }),
    },
    [body],
  );
}

/** 把 `link=` 解析为最终锚点；resolver 空值规则与普通链接一致。 */
function resolveFileLinkAnchor(
  context: BuildContext,
  node: WikitextFile,
  link: Exclude<FileLinkTarget, { kind: "none" }>,
  title: string | undefined,
): FileLinkAnchor | null {
  const request: WikitextLinkRequest =
    link.kind === "internal"
      ? {
          kind: link.kind,
          target: link.target,
          ...(link.page === undefined ? {} : { page: link.page }),
          ...(link.fragment === undefined ? {} : { fragment: link.fragment }),
        }
      : { kind: link.kind, target: link.url };
  const resolved = context.resolveLink?.(request, {
    document: context.document,
    ast: context.ast,
    node: auxiliaryLinkNode(node, request.target, request.page, request.fragment, request.kind),
  });
  const href = resolvedHref(context, resolved, link.kind === "external" ? link.url : null);
  if (href === null) {
    return null;
  }
  return {
    href,
    ...(title === undefined ? {} : { title }),
    ...(resolved?.target ? { target: resolved.target } : {}),
  };
}

function imageElement(context: BuildContext, node: WikitextFile): Element {
  const parameters = getFileParameters(node);
  const blockLayout = node.block || fileLayoutIsBlock(parameters.parameters);
  const request = {
    name: parameters.name,
    parameters: parameters.parameters,
    ...(parameters.width === undefined ? {} : { width: parameters.width }),
    ...(parameters.height === undefined ? {} : { height: parameters.height }),
    ...(parameters.alt === undefined ? {} : { alt: parameters.alt }),
    ...(parameters.caption === undefined ? {} : { caption: parameters.caption }),
  };
  const resolved = context.resolveImage?.(request, {
    document: context.document,
    ast: context.ast,
    node,
  });
  const src = resolved?.src
    ? sanitizeImageUrl(resolved.src, { allowRelative: context.policy.allowRelativeImages })
    : null;
  if (src) {
    context.authorizedImages.add(src);
  }
  const width = clampDimension(resolved?.width ?? parameters.width);
  const height = clampDimension(resolved?.height ?? parameters.height);
  const captionText = semanticText(node.children);
  const alt = resolved?.alt ?? parameters.alt ?? (captionText || parameters.name);
  const framed = parameters.format === "framed" || parameters.format === "manualthumb";
  const visibleCaption = framed || parameters.format === "thumbnail";
  // 没有可见说明时，MediaWiki 把说明文字放进图片包装的 title 作为提示。
  const tooltip = !visibleCaption && captionText ? captionText : undefined;

  if (!src) {
    reportDegrade(
      context,
      node,
      "FILE_PLACEHOLDER",
      `File "${parameters.name}" could not be resolved to an image and is rendered as a placeholder.`,
    );
  }
  const descriptionAnchor = (): FileLinkAnchor | null => {
    const href = resolveInternalHref(
      context,
      node,
      `File:${parameters.name}`,
      `File:${parameters.name}`,
    );
    return href === null
      ? null
      : { href, description: true, ...(tooltip === undefined ? {} : { title: tooltip }) };
  };
  let body: ElementContent;
  if (src) {
    const image = element(
      "img",
      {
        className: ["mw-file-element"],
        src,
        alt,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
      },
      [],
    );
    image.data = { wikitext: { ...mark(node).wikitext, imageSource: "resolver" } };
    body = image;
    const link = parameters.link === undefined ? undefined : parseFileLinkTarget(parameters.link);
    let anchor: FileLinkAnchor | null;
    if (link === undefined) {
      anchor = descriptionAnchor();
    } else if (link.kind === "none") {
      anchor = null;
    } else {
      const title = link.kind === "internal" ? (tooltip ?? titleText(link.page ?? "")) : tooltip;
      anchor = resolveFileLinkAnchor(context, node, link, title);
    }
    body = anchor
      ? fileLinkElement(anchor, body)
      : // MediaWiki 新媒体 DOM 中，没有链接的图片仍由 span 包裹。
        element("span", tooltip === undefined ? {} : { title: tooltip }, [body]);
  } else {
    body = element("span", { className: ["wikitext-file__label"] }, [
      textNode(`${context.labels.filePlaceholder}: ${parameters.name}`),
    ]);
    const anchor = descriptionAnchor();
    if (anchor !== null) {
      body = fileLinkElement(anchor, body);
    }
  }

  // 行内图片也需转换说明内容，登记其中的引用并推进匿名外链编号。
  const caption = convertChildren(context, node.children);
  const placeholderClasses = src ? [] : ["wikitext-file", "wikitext-file--placeholder"];
  // MediaWiki 按源码是否写了有效宽度决定 mw-default-size；resolver 返回的最终宽度不参与。
  const explicitWidth = parameters.width !== undefined;
  const mwClasses = [
    ...(explicitWidth || framed ? [] : ["mw-default-size"]),
    ...(parameters.alignment ? [`mw-halign-${parameters.alignment}`] : []),
    ...(parameters.verticalAlignment ? [`mw-valign-${parameters.verticalAlignment}`] : []),
    ...(parameters.border ? ["mw-image-border"] : []),
    ...(parameters.className ? [parameters.className] : []),
  ];
  const className = classNames(...placeholderClasses, ...mwClasses);
  const classProperties = className.length > 0 ? { className } : {};
  const type = fileTypeof(parameters.format);
  if (blockLayout) {
    return element(
      "figure",
      {
        ...classProperties,
        typeof: type,
        dataNodeId: node.id,
      },
      [body, element("figcaption", {}, caption)],
      node,
    );
  }
  return element(
    "span",
    {
      ...classProperties,
      typeof: type,
      dataNodeId: node.id,
    },
    [body],
    node,
  );
}

function parameterList(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "template" | "parserFunction" }>,
): Element {
  const items: Element[] = [];
  for (const parameter of node.children) {
    if (parameter.type !== "templateParameter") {
      continue;
    }
    const name = parameter.anonymous ? String(parameter.index ?? "") : parameter.name;
    items.push(
      element(
        "li",
        { className: ["wikitext-template__param"] },
        [
          element("span", { className: ["wikitext-template__param-name"] }, [textNode(name)]),
          element("span", { className: ["wikitext-template__param-eq"] }, [textNode("=")]),
          element(
            "span",
            { className: ["wikitext-template__param-value"] },
            convertChildren(context, parameter.children),
          ),
        ],
        parameter,
      ),
    );
  }
  return element("ul", { className: ["wikitext-template__params"] }, items);
}

function templateElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "template" | "parserFunction" }>,
): Element {
  const template = node.type === "template";
  const label = template
    ? `${context.labels.templateNotExpanded}: ${node.displayName}`
    : `${context.labels.parserFunctionNotEvaluated}: ${node.name}`;
  if (node.block) {
    const className = template
      ? "wikitext-template wikitext-template--block"
      : "wikitext-magic-word wikitext-magic-word--block";
    return element(
      "details",
      { className: classNames(className), dataNodeId: node.id },
      [
        element("summary", { className: ["wikitext-template__summary"] }, [textNode(label)]),
        parameterList(context, node),
      ],
      node,
    );
  }
  const className = template
    ? "wikitext-template wikitext-template--inline"
    : "wikitext-magic-word";
  return element(
    "span",
    {
      className: classNames(className),
      dataNodeId: node.id,
      title: sourceOf(context, node),
    },
    [textNode(label)],
    node,
  );
}

function argumentElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "argument" }>,
): Element {
  const children: ElementContent[] = [textNode(node.name ? `{{{${node.name}}}}` : "{{{…}}}")];
  if (node.children.length > 0) {
    children.push(
      element("span", { className: ["wikitext-argument__default"] }, [
        textNode(" ← "),
        ...convertChildren(context, node.children),
      ]),
    );
  }
  return element(
    "span",
    {
      className: ["wikitext-argument"],
      dataNodeId: node.id,
      title: sourceOf(context, node),
    },
    children,
    node,
  );
}

/** `;; T: D` 的释义可嵌在同一行打开的子列表内。去掉这些外壳，后续行仍保留原有层级。 */
function unwrapDescription(children: ElementContent[], levels: number): ElementContent[] {
  const list = children[0];
  if (!levels || !list || !isWikiList(list)) return children;
  const first = list.children[0];
  if (first?.type !== "element") return children;
  const body = unwrapDescription(first.children, levels - 1);
  const rest = list.children.slice(1);
  return [...body, ...(rest.length ? [{ ...list, children: rest }] : []), ...children.slice(1)];
}

/** 引用区打断嵌套列表时，逐层拆开容器，直到引用区与最外层列表并列。 */
function listElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "list" | "definitionList" }>,
): ElementContent[] {
  const tag = node.type === "definitionList" ? "dl" : node.ordered ? "ol" : "ul";
  const breaks = context[REFERENCE_STATE].listBreaks;
  const output: ElementContent[] = [];
  let items: ElementContent[] = [];
  const flush = (): void => {
    if (items.length) output.push(element(tag, {}, items, node));
    items = [];
  };
  for (let index = 0; index < node.children.length; index++) {
    const item = node.children[index]!;
    const converted = convert(context, item);
    if (Array.isArray(converted)) {
      items.push(...converted);
      continue;
    }
    if (!converted) continue;
    if (converted.type !== "element") {
      items.push(converted);
      continue;
    }
    let children = converted.children;
    const prefix = referencePrefix(item);
    if (prefix && children[0]?.type === "element" && isReferenceSection(children[0])) {
      // 先转换再判断，避免预估脚注分组、重复消费脚注或重复调用链接回调。
      let end = 1;
      for (; end < children.length; end++) {
        const child = children[end]!;
        if (child.type !== "element" || !isReferenceSection(child)) break;
      }
      const body = [textNode(prefix.prefix), ...children.slice(end)];
      const next = node.children[index + 1];
      if (prefix.separator && next?.type === "definitionDescription") {
        index++;
        const description = convertChildren(context, next.children);
        body.push(textNode(prefix.separator), ...unwrapDescription(description, prefix.levels));
      }
      const tail = body.findIndex((child) => isWikiList(child) || breaks.has(child));
      const line = tail < 0 ? body : body.slice(0, tail);
      const interrupted = [...children.slice(0, end), ...splitParagraphContent(line, item, {})];
      for (const part of interrupted) breaks.add(part);
      children = tail < 0 ? interrupted : [...interrupted, ...body.slice(tail)];
    }
    if (!breaks.size || !children.some((child) => breaks.has(child))) {
      items.push(converted);
      continue;
    }
    let start = 0;
    for (const [position, child] of children.entries()) {
      if (!breaks.has(child)) continue;
      if (position > start) items.push({ ...converted, children: children.slice(start, position) });
      flush();
      output.push(child);
      start = position + 1;
    }
    if (start < children.length) items.push({ ...converted, children: children.slice(start) });
  }
  flush();
  return output;
}

function isWikiList(child: ElementContent): child is Element {
  const type = (child.data as WikitextHastData | undefined)?.wikitext?.type;
  return child.type === "element" && (type === "list" || type === "definitionList");
}

function htmlTableElement(
  node: WikitextHtmlElement,
  properties: Properties,
  children: ElementContent[],
): ElementContent[] {
  const before: ElementContent[] = [];
  const normalizedChildren: ElementContent[] = [];
  let rows: Element[] = [];
  let cells: Element[] = [];
  const flushCells = (): void => {
    if (cells.length === 0) return;
    rows.push(element("tr", {}, cells));
    cells = [];
  };
  const flushRows = (): void => {
    flushCells();
    if (rows.length === 0) return;
    applyTableLayout([rows], () =>
      element("td", { className: ["wikitext-table__cell--filler"] }, []),
    );
    normalizedChildren.push(element("tbody", {}, rows));
    rows = [];
  };

  for (const child of children) {
    if (child.type === "text" && !isBlankAscii(child.value)) {
      before.push(child);
      continue;
    }
    if (child.type === "element" && (child.tagName === "td" || child.tagName === "th")) {
      cells.push(child);
    } else if (child.type === "element" && child.tagName === "tr") {
      flushCells();
      rows.push(child);
    } else {
      flushRows();
      normalizedChildren.push(child);
    }
  }
  flushRows();
  return [...before, element("table", properties, normalizedChildren, node)];
}

function tableElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "table" }>,
): ElementContent[] {
  const properties = sourceProperties(context, node, "table");
  const before: ElementContent[] = [];
  const children: Element[] = [];
  const rowGroups: Element[][] = [];
  let rows: Element[] | undefined;
  for (const row of node.children) {
    if (row.type === "tableCaption") {
      children.push(
        element(
          "caption",
          sourceProperties(context, row, "caption"),
          convertChildren(context, row.children),
          row,
        ),
      );
      rows = undefined;
      continue;
    }
    if (row.type !== "tableRow") {
      before.push(...convertChildren(context, [row]));
      continue;
    }
    if (!rows) {
      rows = [];
      rowGroups.push(rows);
      children.push(element("tbody", {}, rows));
    }
    const rowProperties = sourceProperties(context, row, "tr");
    rows.push(
      element(
        "tr",
        rowProperties,
        row.children.map((cell) => {
          if (cell.type !== "tableCell") {
            return textNode("");
          }
          const cellNames = sourceProperties(context, cell, cell.kind);
          if (cell.kind === "th" && cellNames.scope === undefined) {
            cellNames.scope = "col";
          }
          return element(
            cell.kind === "th" ? "th" : "td",
            cellNames,
            convertChildren(context, cell.children),
            cell,
          );
        }),
        row,
      ),
    );
  }
  applyTableLayout(rowGroups, () =>
    element("td", { className: ["wikitext-table__cell--filler"] }, []),
  );

  return [...before, element("table", { ...properties, dataNodeId: node.id }, children, node)];
}

function htmlElement(
  context: BuildContext,
  node: WikitextHtmlElement,
): Element | ElementContent[] | null {
  if (node.blocked) {
    reportDegrade(
      context,
      node,
      "BLOCKED_HTML",
      `HTML tag "${node.tag}" is blocked by the security policy; its content is not rendered.`,
    );
    if (node.block) {
      return element(
        "section",
        {
          className: ["wikitext-blocked-html-block"],
          dataNodeType: node.tag,
          role: "note",
        },
        [textNode(`${context.labels.blockedHtml}: ${node.tag}`)],
        node,
      );
    }
    return element(
      "span",
      { className: ["wikitext-blocked-html"], dataNodeId: node.id },
      [textNode(`${context.labels.blockedHtml}: ${node.tag}`)],
      node,
    );
  }
  const attributes = sourceProperties(context, node, node.tag);
  if (node.block) {
    const properties = {
      ...attributes,
      dataNodeId: node.id,
    };
    const children = convertChildren(context, node.children);
    if (node.tag === "p") {
      const paragraphs = splitParagraphContent(children, node, properties);
      return paragraphs.length > 0 ? paragraphs : element("p", properties, children, node);
    }
    if (node.tag === "table") {
      return htmlTableElement(node, properties, children);
    }
    if (node.tag === "pre") {
      return preElement(context, properties, children, node);
    }
    return element(node.tag, properties, children, node);
  }
  return element(
    node.tag,
    attributes,
    node.selfClosing ? [] : convertChildren(context, node.children),
    node,
  );
}

function redirectElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "redirect" }>,
): Element {
  const title = titleText(node.page ?? node.target);
  // 重定向标签是标题文本加片段，与 MediaWiki 一样使用规范化后的形式。
  const label =
    node.page !== undefined && node.fragment !== undefined
      ? `${title}#${node.fragment.replace(/_/gu, " ")}`
      : title;
  const href = resolveInternalHref(context, node, node.target, node.page, node.fragment);
  return element(
    "div",
    { className: ["redirectMsg"], role: "note", dataNodeId: node.id },
    [
      element("p", {}, [textNode(`${context.labels.redirectTo}:`)]),
      element("ul", { className: ["redirectText"] }, [
        element("li", {}, [
          element(
            href ? "a" : "span",
            {
              title,
              ...(href ? { href } : {}),
            },
            [textNode(label)],
          ),
        ]),
      ]),
    ],
    node,
  );
}

function convert(
  context: BuildContext,
  node: WikitextNode,
  leadingBlank?: ElementContent[],
  trailing?: ReferenceSpacing,
): ElementContent | ElementContent[] | null {
  // handler 可以覆盖任意语义类型（包括内建类型）；返回 undefined 表示回退到内建规则。
  const custom = context.handlers?.[node.type] as WikitextHastHandler | undefined;
  if (custom) {
    const result = custom(node, context);
    if (result !== undefined) {
      return result;
    }
  }
  switch (node.type) {
    case "root":
      return convertChildren(context, node.children);
    case "paragraph":
      return paragraphElement(context, node, leadingBlank);
    case "text":
      return textNode(node.value, mark(node));
    case "heading":
      return element(`h${node.level}`, {}, convertChildren(context, node.children), node);
    case "strong":
      return element("b", {}, convertChildren(context, node.children), node);
    case "emphasis":
      return element("i", {}, convertChildren(context, node.children), node);
    case "thematicBreak":
      return element("hr", { dataNodeId: node.id }, [], node);
    case "lineBreak":
      return element("br", {}, [], node);
    case "preformatted":
      return preformattedElement(context, node, trailing);
    case "link":
      return linkElement(context, node);
    case "file":
      return imageElement(context, node);
    case "list":
    case "definitionList":
      return listElement(context, node);
    case "listItem":
      return element("li", {}, convertChildren(context, node.children), node);
    case "definitionTerm":
      return element("dt", {}, convertChildren(context, node.children), node);
    case "definitionDescription":
      return element("dd", {}, convertChildren(context, node.children), node);
    case "table":
      return tableElement(context, node);
    case "tableRow":
    case "tableCell":
    case "tableCaption":
      return null;
    case "template":
    case "parserFunction":
      return templateElement(context, node);
    case "argument":
      return argumentElement(context, node);
    case "reference":
      return referenceElement(context, node);
    case "extension":
      return node.name === "references"
        ? referenceList(context, node)
        : extensionElement(context, node);
    case "unknown":
      if (node.reason !== "nestedTableUnsupported") {
        reportDegrade(
          context,
          node,
          "UNKNOWN_NODE",
          `Semantic node "${node.parserType}" has no renderer and is shown as a source card.`,
        );
      }
      return unknownElement(context, node, node.parserType, node.value, node.block, node.reason);
    case "htmlElement":
      return htmlElement(context, node);
    case "redirect":
      return redirectElement(context, node);
    case "code":
      return element("code", {}, [textNode(node.value)], node);
    case "behaviorSwitch": {
      const name = node.name.toLowerCase();
      if (node === context[TOC_STATE]) {
        return tocPlaceholder();
      }
      if (name !== "toc" && name !== "notoc" && name !== "forcetoc") {
        reportDegrade(
          context,
          node,
          "BEHAVIOR_SWITCH_IGNORED",
          `Behavior switch "${node.name}" has no effect in this renderer.`,
          "info",
        );
      }
      return null;
    }
    case "comment":
    case "category":
      return null;
    default: {
      context.reportDiagnostic({
        code: "UNKNOWN_NODE",
        stage: "hast",
        severity: "warning",
        message: `No HAST handler registered for semantic node type "${node.type}"; rendered as a safe card.`,
        ...(node.origin ? { location: node.origin } : {}),
      });
      return unknownElement(context, node, node.type, sourceOf(context, node), false);
    }
  }
}

/**
 * 把语义树转换为 HAST，同时收集图片授权与诊断信息。
 * 只产出语义属性与 TOC 占位；链接/图片策略、标题锚点与目录放置统一由 finalize 负责。
 * @param input 转换输入。
 */
export function toHast(input: WikitextToHastInput): WikitextToHastResult {
  const state: ReferenceState = {
    groups: new Map(),
    buildingList: false,
    nextKey: 0,
    listBreaks: new Set(),
  };
  const linkState: LinkState = { nextAutonumber: 1 };
  const symbols = scanSymbols(input.ast);
  const toc: WikitextTocMode = !input.tocSettings.enabled
    ? "none"
    : symbols.toc
      ? "marker"
      : symbols.forcetoc
        ? "force"
        : symbols.notoc
          ? "none"
          : "auto";
  let build!: BuildContext;
  build = {
    ...input,
    [REFERENCE_STATE]: state,
    [LINK_STATE]: linkState,
    [TOC_STATE]: symbols.toc,
    convert: (node) => convert(build, node),
    convertChildren: (nodes) => convertChildren(build, nodes),
    reportDiagnostic: (diagnostic) => {
      input.diagnostics.push(diagnostic);
    },
  };
  const first = build.ast.children[0];
  const top = first && first.type === "redirect" ? [first] : build.ast.children;
  const children = convertChildren(build, top);
  children.push(...remainingReferences(build));
  const categories = categoriesFooter(build, symbols.categories);
  if (categories) {
    children.push(categories);
  }
  return {
    hast: { type: "root", children },
    authorizedImages: build.authorizedImages,
    toc,
  };
}
