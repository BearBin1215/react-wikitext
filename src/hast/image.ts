import type { Element, ElementContent } from "hast";
import type { WikitextFile } from "../ast/model";
import { isBlockFileOption } from "../ast/file-options";
import { getFileParameters } from "../ast/helpers";
import { fileLinkRequest } from "../shared/title";
import { auxiliaryLinkNode, resolveInternalHref, resolvedHref, titleText } from "./links";
import {
  classNames,
  element,
  mark,
  reportDegrade,
  textNode,
  type BuildContext,
} from "./primitives";
import { clampDimension, sanitizeImageUrl } from "./sanitize";

/** 图库与独立文件使用相同的请求、来源标记和图片地址策略。 */
function resolveFileImage(context: BuildContext, node: WikitextFile, className: string) {
  const parameters = getFileParameters(node);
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
  if (!src) return { parameters };
  context.authorizedImages.add(src);
  const width = clampDimension(resolved?.width ?? parameters.width);
  const height = clampDimension(resolved?.height ?? parameters.height);
  const alt = resolved?.alt ?? parameters.alt ?? (parameters.caption?.trim() || parameters.name);
  const image = element(
    "img",
    {
      className: [className],
      src,
      alt,
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    },
    [],
  );
  image.data = { wikitext: { ...mark(node).wikitext, imageSource: "resolver" } };
  return { parameters, image };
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

/** 普通文件和画廊共享显式链接的调用参数、地址策略与标题规则。 */
function imageAnchor(
  context: BuildContext,
  node: WikitextFile,
  value: string | undefined,
  tooltip?: string,
): FileLinkAnchor | null | undefined {
  const request = fileLinkRequest(value);
  if (!request) return request;
  const title =
    request.kind === "internal" ? (tooltip ?? titleText(context, request.page ?? "")) : tooltip;
  const resolved = context.resolveLink?.(request, {
    document: context.document,
    ast: context.ast,
    node: auxiliaryLinkNode(node, request.target, request.page, request.fragment, request.kind),
  });
  const href = resolvedHref(context, resolved, request.kind === "external" ? request.target : null);
  if (href === null) {
    return null;
  }
  return {
    href,
    ...(title === undefined ? {} : { title }),
    ...(resolved?.target ? { target: resolved.target } : {}),
  };
}

/** 画廊只在图片已获授权且明确指定目标时创建链接。 */
export function galleryMedia(
  context: BuildContext,
  node: WikitextFile,
): { media: Element; resolved: boolean } {
  const { parameters, image } = resolveFileImage(context, node, "wikitext-gallery__image");
  if (!image) {
    return {
      media: element("span", { className: ["wikitext-gallery__label"] }, [textNode(node.name)]),
      resolved: false,
    };
  }
  const anchor = imageAnchor(context, node, parameters.link);
  return { media: anchor ? fileLinkElement(anchor, image) : image, resolved: true };
}

export function imageElement(context: BuildContext, node: WikitextFile): Element {
  const { parameters, image } = resolveFileImage(context, node, "mw-file-element");
  const captionText = parameters.caption?.trim();
  const blockLayout =
    node.block || parameters.parameters.some(({ name }) => isBlockFileOption(name));
  const framed = parameters.format === "framed" || parameters.format === "manualthumb";
  const visibleCaption = framed || parameters.format === "thumbnail";
  // 没有可见说明时，MediaWiki 把说明文字放进图片包装的 title 作为提示。
  const tooltip = !visibleCaption && captionText ? captionText : undefined;

  if (!image) {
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
  if (image) {
    const explicit = imageAnchor(context, node, parameters.link, tooltip);
    const anchor = explicit === undefined ? descriptionAnchor() : explicit;
    body = anchor
      ? fileLinkElement(anchor, image)
      : // MediaWiki 新媒体 DOM 中，没有链接的图片仍由 span 包裹。
        element("span", tooltip === undefined ? {} : { title: tooltip }, [image]);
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
  const caption = context.convertChildren(node.children);
  const placeholderClasses = image ? [] : ["wikitext-file", "wikitext-file--placeholder"];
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
