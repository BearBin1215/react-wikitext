import type { Element, ElementContent, Text } from "hast";
import type { WikitextExtension, WikitextFile, WikitextOrigin } from "../ast/model";
import { BLOCK_HTML_TAGS } from "../shared/html-tags";
import { sanitizeImageUrl } from "./sanitize";
import {
  classNames,
  element,
  mark,
  preElement,
  reportDegrade,
  sourceOf,
  sourceProperties,
  textNode,
  unknownElement,
  type BuildContext,
} from "./primitives";
import type { WikitextHastData } from "./types";

const GALLERY_COMMENT = /<!--[\s\S]*?-->/gu;

/**
 * 诗内的块级标签：块级 HTML 词表加上库生成的块级输出（`hr` 与降级卡片）。
 * 其余内容由 MediaWiki 的块级整理包进 `<p>`。
 */
const POEM_BLOCK_TAGS: ReadonlySet<string> = new Set([...BLOCK_HTML_TAGS, "hr", "section"]);

function sourceOrigin(node: ElementContent): WikitextOrigin | undefined {
  return (node as ElementContent & { data?: WikitextHastData }).data?.wikitext?.origin;
}

/** 水平线后的正文若仍处于同一源码行，站点会先在段落外输出。 */
function hasSameLineTail(
  context: BuildContext,
  children: readonly ElementContent[],
  index: number,
): boolean {
  const ruleOrigin = sourceOrigin(children[index]!);
  if (!ruleOrigin) return false;
  for (let cursor = index + 1; cursor < children.length; cursor++) {
    const child = children[cursor]!;
    const origin = sourceOrigin(child);
    if (!origin) continue;
    if (origin.sourceId !== ruleOrigin.sourceId || origin.start < ruleOrigin.end) return false;
    return !sourceOf(context, {
      origin: { sourceId: ruleOrigin.sourceId, start: ruleOrigin.end, end: origin.start },
    }).includes("\n");
  }
  return false;
}

/** 把连续行内内容分组，并保留水平线后的行结构。 */
function poemParagraphs(
  context: BuildContext,
  children: readonly ElementContent[],
): ElementContent[] {
  const result: ElementContent[] = [];
  let run: ElementContent[] = [];
  let unwrappedRuleTail = false;
  let tailBreakSeen = false;
  const flush = (): void => {
    if (run.length > 0) {
      result.push(element("p", {}, run));
      run = [];
    }
  };
  for (const [index, child] of children.entries()) {
    if (child.type === "element" && POEM_BLOCK_TAGS.has(child.tagName)) {
      flush();
      result.push(child);
      unwrappedRuleTail = child.tagName === "hr" && hasSameLineTail(context, children, index);
      tailBreakSeen = false;
      continue;
    }
    if (unwrappedRuleTail) {
      result.push(child);
      if (tailBreakSeen) {
        unwrappedRuleTail = false;
        tailBreakSeen = false;
      } else if (child.type === "element" && child.tagName === "br") {
        tailBreakSeen = true;
      }
      continue;
    }
    run.push(child);
  }
  flush();
  return result;
}

/**
 * 扩展标签的默认渲染。
 *
 * 每个标签都有明确的降级路径：不认识的标签输出源码卡片并记录
 * `EXTENSION_UNSUPPORTED`，不会把原始 HTML 直接交给浏览器。
 * @param context 转换上下文。
 * @param node 扩展标签节点。
 */
export function extensionElement(
  context: BuildContext,
  node: WikitextExtension,
): Element | Text | null {
  const raw = node.raw ?? "";
  switch (node.name) {
    case "nowiki":
      // MediaWiki 1.43 的 nowiki 只输出纯文本，不生成包裹元素。
      return textNode(raw);
    case "pre":
      return preElement(
        context,
        { className: ["wikitext-ext-pre"], dataNodeId: node.id },
        [textNode(raw)],
        node,
      );
    case "syntaxhighlight": {
      const language =
        node.attributes.find((attribute) => attribute.name === "lang")?.value?.trim() ?? "";
      const safeLanguage = /^[A-Za-z0-9_-]+$/u.test(language) ? language.toLowerCase() : "";
      const classes = ["wikitext-ext-code", ...(safeLanguage ? [`language-${safeLanguage}`] : [])];
      return element(
        "pre",
        { className: classes, dataNodeId: node.id },
        [
          element("code", safeLanguage ? { className: [`language-${safeLanguage}`] } : {}, [
            textNode(raw),
          ]),
        ],
        node,
      );
    }
    case "poem": {
      // MediaWiki 的 Poem 扩展输出 `div.poem`；内容已按行重建，这里只负责分组与属性。
      const properties = sourceProperties(context, node, "div");
      const userClasses = Array.isArray(properties.className)
        ? (properties.className as string[])
        : [];
      const compact = node.attributes.some((attribute) => attribute.name === "compact");
      const children = context.convertChildren(node.children);
      return element(
        "div",
        {
          ...properties,
          className: classNames("poem", ...userClasses),
          dataNodeId: node.id,
        },
        compact ? children : poemParagraphs(context, children),
        node,
      );
    }
    case "math":
      return element(
        "code",
        { className: ["wikitext-math"], dataNodeId: node.id, title: context.labels.unknownNode },
        [textNode(raw)],
        node,
      );
    case "gallery": {
      const items = raw
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .flatMap((line) => {
          const [file = "", ...rest] = line.split("|");
          // 文件名段含注释或以 # 开头（gallery 注释行）的行整行跳过；其余无效文件名仍显示占位。
          if (file.includes("<!--") || file.startsWith("#")) {
            return [];
          }
          return [{ file, caption: rest.join("|").replace(GALLERY_COMMENT, "").trim() }];
        });
      return element(
        "div",
        { className: ["wikitext-gallery"], dataNodeId: node.id },
        items.map(({ file, caption }) => {
          const name = file.replace(/^(?:File|Image):/iu, "").trim();
          // gallery 行不是独立的 file 节点；给 resolver 一个等价的最小文件节点。
          const fileNode: WikitextFile = {
            type: "file",
            id: node.id,
            name,
            parameters: [],
            captionKind: "none",
            attributes: [],
            children: [],
            ...(node.origin ? { origin: node.origin } : {}),
          };
          const resolved = context.resolveImage?.(
            { name, parameters: [], caption },
            { document: context.document, ast: context.ast, node: fileNode },
          );
          const src = resolved?.src
            ? sanitizeImageUrl(resolved.src, { allowRelative: context.policy.allowRelativeImages })
            : null;
          if (src) {
            context.authorizedImages.add(src);
          }
          let media: ElementContent;
          if (src) {
            const image = element(
              "img",
              {
                className: ["wikitext-gallery__image"],
                src,
                alt: resolved?.alt ?? (caption || name),
              },
              [],
            );
            image.data = { wikitext: { ...mark(node).wikitext, imageSource: "resolver" } };
            media = image;
          } else {
            media = element("span", { className: ["wikitext-gallery__label"] }, [textNode(name)]);
          }
          return element(
            "figure",
            {
              className: [
                "wikitext-gallery__item",
                src ? "wikitext-gallery__item--media" : "wikitext-gallery__item--placeholder",
              ],
            },
            [
              media,
              ...(caption
                ? [
                    element("figcaption", { className: ["wikitext-gallery__caption"] }, [
                      textNode(caption),
                    ]),
                  ]
                : []),
            ],
          );
        }),
        node,
      );
    }
    default:
      reportDegrade(
        context,
        node,
        "EXTENSION_UNSUPPORTED",
        `Extension tag "${node.name}" has no default renderer and is shown as a source card.`,
      );
      return unknownElement(context, node, "ext", sourceOf(context, node), node.block);
  }
}
