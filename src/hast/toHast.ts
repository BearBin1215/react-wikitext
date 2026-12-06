import type { Element, ElementContent, Properties } from "hast";
import {
  isWikitextParentNode,
  type WikitextCategory,
  type WikitextExtension,
  type WikitextFile,
  type WikitextHtmlElement,
  type WikitextLink,
  type WikitextNode,
  type WikitextReference,
} from "../ast/model";
import { getFileParameters } from "../ast/helpers";
import { fileLayoutIsBlock } from "../ast/file-options";
import {
  classNames,
  element,
  LINK_STATE,
  mark,
  REFERENCE_STATE,
  reportDegrade,
  sourceOf,
  sourceProperties,
  textNode,
  TOC_STATE,
  unknownElement,
  withClassName,
  type BuildContext,
  type LinkState,
  type ReferenceEntry,
  type ReferenceGroupState,
  type ReferenceState,
} from "./primitives";
import { extensionElement } from "./extensions";
import {
  REFERENCE_COLUMNS_CLASS,
  REFERENCE_GROUP_PROPERTY,
  REFERENCE_LIST_CLASS,
  REFERENCE_PLACEHOLDER_CLASS,
  REFERENCE_SECTION_CLASS,
  REFERENCE_TEXT_CLASS,
  REFERENCE_WRAP_CLASS,
  referenceGroupName,
  referenceNoteId,
} from "./references";
import { applyTableLayout } from "./tableLayout";
import { TOC_DATA_PROPERTY, TOC_PLACEHOLDER_CLASS } from "./toc";
import { clampDimension, sanitizeHref, sanitizeImageUrl } from "./sanitize";
import { isExternalHref } from "../shared/url";
import type {
  WikitextHastHandler,
  WikitextLinkRequest,
  WikitextResolvedLink,
  WikitextToHastInput,
  WikitextToHastResult,
  WikitextTocMode,
} from "./types";

const OPAQUE_SYMBOL_TYPES = new Set(["template", "parserFunction", "argument"]);

/** 一次预扫描得到的分类、目录与行为开关。 */
interface SymbolScan {
  readonly categories: WikitextCategory[];
  readonly toc: boolean;
  readonly notoc: boolean;
  readonly forcetoc: boolean;
}

function scanSymbols(root: WikitextNode): SymbolScan {
  const categories: WikitextCategory[] = [];
  let toc = false;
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
      toc ||= name === "toc";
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

function isTocSwitch(node: WikitextNode): boolean {
  return node.type === "behaviorSwitch" && node.name.toLowerCase() === "toc";
}

/** 显式 `__TOC__` 的占位；放置位置与阈值由 finalize 统一决定。 */
function tocPlaceholder(): Element {
  return element(
    "div",
    {
      className: [TOC_PLACEHOLDER_CLASS],
      [TOC_DATA_PROPERTY]: "explicit",
    },
    [],
  );
}

function isIgnorableInline(node: WikitextNode): boolean {
  return (
    node.type === "category" ||
    node.type === "behaviorSwitch" ||
    node.type === "comment" ||
    (node.type === "text" && node.value.trim() === "")
  );
}

function hasVisibleContent(nodes: readonly WikitextNode[]): boolean {
  return nodes.some((node) => !isIgnorableInline(node));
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
      className: ["wikitext-categories__label"],
      title: "Special:Categories",
      ...(labelHref ? { href: labelHref } : {}),
    },
    [textNode(context.labels.categories)],
  );
  return element(
    "div",
    {
      id: "catlinks",
      className: ["catlinks", "wikitext-categories"],
      role: "navigation",
      dataMw: "interface",
    },
    [
      element(
        "div",
        {
          id: "mw-normal-catlinks",
          className: ["mw-normal-catlinks", "wikitext-categories__inner"],
        },
        [
          label,
          textNode(": "),
          element(
            "ul",
            { className: ["wikitext-categories__list"], role: "list" },
            categories.map((category) => {
              const target = categoryTitle(category.target);
              const href = resolveInternalHref(context, category, target, target);
              return element("li", { className: ["wikitext-categories__item"] }, [
                element(
                  href ? "a" : "span",
                  {
                    className: ["wikitext-link", "wikitext-categories__link"],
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
): ElementContent | ElementContent[] | null {
  // 段内的 `__TOC__` 移到段落外，避免把块级目录放进 `<p>`；`__NOTOC__` 或选项关闭时不放目录。
  const markerIndex =
    context[TOC_STATE].mode === "marker" ? node.children.findIndex(isTocSwitch) : -1;
  const content =
    markerIndex >= 0
      ? node.children.filter((_child, index) => index !== markerIndex)
      : node.children;
  const paragraph = hasVisibleContent(content)
    ? element("p", { className: ["wikitext-paragraph"] }, convertChildren(context, content), node)
    : undefined;
  if (markerIndex < 0) {
    return paragraph ?? null;
  }
  const placeholder = tocPlaceholder();
  if (!paragraph) {
    return placeholder;
  }
  const before = node.children.slice(0, markerIndex).every(isIgnorableInline);
  return before ? [placeholder, paragraph] : [paragraph, placeholder];
}

function convertChildren(context: BuildContext, nodes: readonly WikitextNode[]): ElementContent[] {
  const result: ElementContent[] = [];
  for (const child of nodes) {
    const converted = convert(context, child);
    if (Array.isArray(converted)) {
      result.push(...converted);
    } else if (converted) {
      result.push(converted);
    }
  }
  return result;
}

function isEmptyLabel(children: readonly ElementContent[]): boolean {
  return children.every((child) => child.type === "text" && child.value.trim() === "");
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
 * 按 resolver 空值规则得到最终地址：`undefined` 使用调用方给的外链默认地址，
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
    : sanitizeHref(value, { allowRelative: context.policy.allowRelativeLinks });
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

function linkElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "link" }>,
): Element {
  const request = {
    kind: node.kind,
    target: node.target,
    ...(node.page === undefined ? {} : { page: node.page }),
    ...(node.fragment === undefined ? {} : { fragment: node.fragment }),
  };
  const resolved = context.resolveLink?.(request, {
    document: context.document,
    ast: context.ast,
    node,
  });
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
        ? classNames("wikitext-link", "wikitext-link--resolved", ...(missing ? ["new"] : []))
        : classNames(
            "wikitext-ext-link",
            "external",
            autonumber ? "autonumber" : node.kind === "bareExternal" ? "free" : "text",
          );
    // rel 与默认 target 由 finalize 统一处理；这里只保留 resolver 明确要求的打开方式。
    const properties: Properties = {
      className,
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

/** 与 MediaWiki 一致，`link=` 的百分号转义先解码；非法序列保持原文。 */
function decodeFileLink(value: string): string {
  if (!value.includes("%")) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 按 MediaWiki 的 `parseLinkParameter` 分类；`undefined` 表示目标无效，回退说明页链接。 */
function parseFileLinkTarget(value: string): FileLinkTarget | undefined {
  if (value === "") {
    return { kind: "none" };
  }
  if (value.startsWith("//") || isExternalHref(value)) {
    return { kind: "external", url: value };
  }
  const target = decodeFileLink(value).replace(/^:/u, "");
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
      className: anchor.description
        ? ["mw-file-description", "wikitext-file__link"]
        : ["wikitext-file__link"],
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
        className: ["wikitext-file__image", "mw-file-element"],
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
  const stateClass = src ? "wikitext-file--media" : "wikitext-file--placeholder";
  // MediaWiki 按源码是否写了有效宽度决定 mw-default-size；resolver 返回的最终宽度不参与。
  const explicitWidth = parameters.width !== undefined;
  const mwClasses = [
    ...(explicitWidth || framed ? [] : ["mw-default-size"]),
    ...(parameters.alignment ? [`mw-halign-${parameters.alignment}`] : []),
    ...(parameters.verticalAlignment ? [`mw-valign-${parameters.verticalAlignment}`] : []),
    ...(parameters.border ? ["mw-image-border"] : []),
    ...(parameters.className ? [parameters.className] : []),
  ];
  const type = fileTypeof(parameters.format);
  if (blockLayout) {
    return element(
      "figure",
      {
        className: classNames("wikitext-file", "wikitext-file--block", stateClass, ...mwClasses),
        typeof: type,
        dataNodeId: node.id,
      },
      [body, element("figcaption", { className: ["wikitext-file__caption"] }, caption)],
      node,
    );
  }
  return element(
    "span",
    {
      className: classNames("wikitext-file", "wikitext-file--inline", stateClass, ...mwClasses),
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

function unnumberedReference(context: BuildContext, node: WikitextReference): Element {
  return element(
    "sup",
    { className: ["reference", "wikitext-ref"], dataNodeId: node.id, title: node.raw ?? "" },
    [
      element("span", { className: ["wikitext-ref__label"] }, [
        textNode(`[${context.labels.reference}]`),
      ]),
    ],
    node,
  );
}

function referenceGroup(state: ReferenceState, name: string): ReferenceGroupState {
  let group = state.groups.get(name);
  if (!group) {
    group = { name, entries: [], namedEntries: new Map() };
    state.groups.set(name, group);
  }
  return group;
}

/** 生成引用上标；同一注释的再次引用共享编号，但保留独立的上标 id。 */
function referenceSup(context: BuildContext, entry: ReferenceEntry): Element {
  const label = entry.group ? `${entry.group} ${entry.number}` : String(entry.number);
  const sup = element(
    "sup",
    {
      className: ["reference", "wikitext-ref"],
      dataNodeId: entry.firstUse.id,
    },
    [
      element(
        "a",
        {
          className: ["wikitext-ref__link"],
          href: `#${referenceNoteId(entry)}`,
          ariaLabel: `${context.labels.reference} ${label}`,
        },
        [
          element("span", { className: ["cite-bracket"] }, [textNode("[")]),
          textNode(label),
          element("span", { className: ["cite-bracket"] }, [textNode("]")]),
        ],
      ),
    ],
  );
  sup.data = {
    wikitext: {
      ...mark(entry.firstUse).wikitext,
      number: entry.number,
      key: entry.key,
      ...(entry.name ? { name: entry.name } : {}),
      ...(entry.group ? { group: entry.group } : {}),
      occurrence: entry.markers.length + 1,
    },
  };
  return sup;
}

function referenceElement(context: BuildContext, node: WikitextReference): Element {
  const state = context[REFERENCE_STATE];
  if (state.buildingList) {
    // 条目内容再次转换时不能把嵌套 ref 计入编号，否则会产生没有列表项的序号。
    return unnumberedReference(context, node);
  }
  const name = node.name?.trim() || undefined;
  const group = referenceGroup(state, referenceGroupName(node.group));
  let entry = name === undefined ? undefined : group.namedEntries.get(name);
  if (!entry) {
    entry = {
      firstUse: node,
      number: group.entries.length + 1,
      group: group.name,
      key: ++state.nextKey,
      ...(name === undefined ? {} : { name }),
      markers: [],
    };
    group.entries.push(entry);
    if (name !== undefined) {
      group.namedEntries.set(name, entry);
    }
  }
  setReferenceDefinition(context, entry, node);
  const sup = referenceSup(context, entry);
  entry.markers.push(sup);
  return sup;
}

function setReferenceDefinition(
  context: BuildContext,
  entry: ReferenceEntry,
  node: WikitextReference,
): void {
  if ((node.raw ?? "").trim() === "" && node.children.length === 0) {
    return;
  }
  if (entry.definition) {
    reportDegrade(
      context,
      node,
      "REFERENCE_DUPLICATE_DEFINITION",
      `Reference "${entry.name}" is defined more than once; the later definition is ignored.`,
    );
    return;
  }
  entry.definition = node;
}

function referencesPlaceholder(context: BuildContext, list: WikitextExtension): Element {
  const state = context[REFERENCE_STATE];
  const groupName = referenceGroupName(
    list.attributes.find((attribute) => attribute.name === "group")?.value ?? undefined,
  );
  const group = state.groups.get(groupName);
  if (group && !state.buildingList) {
    for (const node of list.children) {
      if (
        node.type !== "reference" ||
        (node.group !== undefined && node.group.trim() !== groupName)
      ) {
        continue;
      }
      // Cite 要求列表内的定义在正文中已有对应的引用。
      const entry = group.namedEntries.get(node.name?.trim() ?? "");
      if (entry) {
        setReferenceDefinition(context, entry, node);
      }
    }
  }
  return element(
    "section",
    {
      className: [REFERENCE_PLACEHOLDER_CLASS],
      [REFERENCE_GROUP_PROPERTY]: groupName,
    },
    [],
    list,
  );
}

function referencesSections(context: BuildContext, state: ReferenceState): Element[] {
  if (state.groups.size === 0) {
    return [];
  }
  state.buildingList = true;
  const sections = [...state.groups.values()].map((group) => {
    const items = group.entries.map((entry) => {
      if (!entry.definition) {
        reportDegrade(
          context,
          entry.firstUse,
          "REFERENCE_MISSING_CONTENT",
          entry.name
            ? `Reference "${entry.name}" has no content.`
            : "An empty reference was defined.",
        );
      }
      const title = entry.definition?.raw ?? entry.firstUse.raw ?? "";
      for (const marker of entry.markers) {
        marker.properties.title = title;
      }
      return element("li", { className: ["wikitext-references__item"] }, [
        element(
          "span",
          { className: [REFERENCE_TEXT_CLASS] },
          convertChildren(context, entry.definition?.children ?? []),
        ),
      ]);
    });
    return element(
      "div",
      {
        className: classNames(
          REFERENCE_WRAP_CLASS,
          REFERENCE_SECTION_CLASS,
          ...(group.entries.length > 10 ? [REFERENCE_COLUMNS_CLASS] : []),
        ),
        role: "doc-endnotes",
        [REFERENCE_GROUP_PROPERTY]: group.name,
      },
      [element("ol", { className: ["references", REFERENCE_LIST_CLASS] }, items)],
    );
  });
  state.buildingList = false;
  return sections;
}

function listElement(
  context: BuildContext,
  node: Extract<
    WikitextNode,
    { type: "list" | "listItem" | "definitionList" | "definitionTerm" | "definitionDescription" }
  >,
): Element {
  if (node.type === "definitionList") {
    return element(
      "dl",
      { className: classNames("wikitext-list", "wikitext-list--dl") },
      convertChildren(context, node.children),
      node,
    );
  }
  if (node.type === "listItem") {
    return element(
      "li",
      { className: ["wikitext-list__item"] },
      convertChildren(context, node.children),
      node,
    );
  }
  if (node.type === "definitionTerm") {
    return element(
      "dt",
      { className: ["wikitext-list__item"] },
      convertChildren(context, node.children),
      node,
    );
  }
  if (node.type === "definitionDescription") {
    return element(
      "dd",
      { className: ["wikitext-list__item"] },
      convertChildren(context, node.children),
      node,
    );
  }
  return element(
    node.ordered ? "ol" : "ul",
    {
      className: classNames(
        "wikitext-list",
        node.ordered ? "wikitext-list--ol" : "wikitext-list--ul",
      ),
    },
    convertChildren(context, node.children),
    node,
  );
}

function tableElement(
  context: BuildContext,
  node: Extract<WikitextNode, { type: "table" }>,
): Element {
  const properties = sourceProperties(context, node, "table");
  const caption = node.children.find((child) => child.type === "tableCaption");
  const rows = node.children.filter((child) => child.type === "tableRow");
  const captionElement = caption
    ? element(
        "caption",
        withClassName(sourceProperties(context, caption, "caption"), "wikitext-table__caption"),
        convertChildren(context, caption.children),
        caption,
      )
    : undefined;

  const rowElements = rows.map((row) => {
    const rowProperties = sourceProperties(context, row, "tr");
    return element(
      "tr",
      withClassName(rowProperties, "wikitext-table__row"),
      row.children.map((cell) => {
        if (cell.type !== "tableCell") {
          return textNode("");
        }
        const cellProperties = sourceProperties(context, cell, cell.kind);
        const cellNames = withClassName(cellProperties, "wikitext-table__cell");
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
    );
  });
  applyTableLayout(rowElements, () =>
    element("td", { className: ["wikitext-table__cell", "wikitext-table__cell--filler"] }, []),
  );

  return element(
    "table",
    { ...withClassName(properties, "wikitext-table"), dataNodeId: node.id },
    [
      ...(captionElement ? [captionElement] : []),
      element("tbody", { className: ["wikitext-table__body"] }, rowElements),
    ],
    node,
  );
}

function htmlElement(context: BuildContext, node: WikitextHtmlElement): Element | null {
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
      ...withClassName(
        attributes,
        "wikitext-html-block",
        `wikitext-html-${node.tag}`,
        /^h[1-6]$/u.test(node.tag) ? "wikitext-heading" : "",
      ),
      dataNodeId: node.id,
    };
    const children = convertChildren(context, node.children);
    if (node.tag === "table") {
      const rows = children.filter(
        (child): child is Element => child.type === "element" && child.tagName === "tr",
      );
      applyTableLayout(rows, () =>
        element("td", { className: ["wikitext-table__cell--filler"] }, []),
      );
    }
    if (node.tag === "pre") {
      return element("pre", { ...properties }, children, node);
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
    { className: ["redirectMsg", "wikitext-redirect"], role: "note", dataNodeId: node.id },
    [
      element("p", { className: ["wikitext-redirect__label"] }, [
        textNode(`${context.labels.redirectTo}:`),
      ]),
      element("ul", { className: ["redirectText", "wikitext-redirect__list"] }, [
        element("li", {}, [
          element(
            href ? "a" : "span",
            {
              className: ["wikitext-redirect__target"],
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
      return paragraphElement(context, node);
    case "text":
      return textNode(node.value, mark(node));
    case "heading":
      return element(
        `h${node.level}`,
        { className: ["wikitext-heading"] },
        convertChildren(context, node.children),
        node,
      );
    case "strong":
      return element("b", {}, convertChildren(context, node.children), node);
    case "emphasis":
      return element("i", {}, convertChildren(context, node.children), node);
    case "thematicBreak":
      return element("hr", { className: ["wikitext-hr"], dataNodeId: node.id }, [], node);
    case "lineBreak":
      return element("br", {}, [], node);
    case "preformatted":
      return element(
        "pre",
        { className: ["wikitext-pre"], dataNodeId: node.id },
        convertChildren(context, node.children),
        node,
      );
    case "link":
      return linkElement(context, node);
    case "file":
      return imageElement(context, node);
    case "list":
    case "listItem":
    case "definitionList":
    case "definitionTerm":
    case "definitionDescription":
      return listElement(context, node);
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
        ? referencesPlaceholder(context, node)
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
      if (context[TOC_STATE].mode === "marker" && name === "toc") {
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
  const state: ReferenceState = { groups: new Map(), buildingList: false, nextKey: 0 };
  const linkState: LinkState = { nextAutonumber: 1 };
  const symbols = scanSymbols(input.ast);
  const toc: WikitextTocMode = !input.tocSettings.enabled
    ? "none"
    : symbols.notoc
      ? "none"
      : symbols.toc
        ? "marker"
        : symbols.forcetoc
          ? "force"
          : "auto";
  let build!: BuildContext;
  build = {
    ...input,
    [REFERENCE_STATE]: state,
    [LINK_STATE]: linkState,
    [TOC_STATE]: { mode: toc },
    convert: (node) => convert(build, node),
    convertChildren: (nodes) => convertChildren(build, nodes),
    reportDiagnostic: (diagnostic) => {
      input.diagnostics.push(diagnostic);
    },
  };
  const first = build.ast.children[0];
  const top = first && first.type === "redirect" ? [first] : build.ast.children;
  const children = convertChildren(build, top);
  children.push(...referencesSections(build, state));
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
