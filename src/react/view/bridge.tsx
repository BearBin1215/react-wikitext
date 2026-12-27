import { createElement, type ReactElement, type ReactNode } from "react";
import type { Element } from "hast";
import type { Components } from "hast-util-to-jsx-runtime";
import { hastNodeId } from "../../snapshots/hast";
import { isExternalHref } from "../../core/url";
import { WIKITEXT_TAG_NAMES } from "../../core/html";
import { useWikitextContext, type WikitextViewContextValue } from "./context";
import { sourceAttributes } from "./sourceAttributes";
import type { WikitextHtmlComponents } from "./types";

interface BridgeProps extends Record<string, unknown> {
  node?: Element;
  children?: ReactNode;
}

const ARIA_ID_REFS = [
  ["aria-labelledby", "ariaLabelledBy"],
  ["aria-controls", "ariaControls"],
] as const;

/** 旧式表格属性的 HAST 属性名，转成 React 可原样输出的全小写属性。 */
const LEGACY_ATTRIBUTE_ALIASES: Readonly<Record<string, string>> = {
  vAlign: "valign",
  bgColor: "bgcolor",
  noWrap: "nowrap",
};

function mapProps(next: Record<string, unknown>, context: WikitextViewContextValue): void {
  for (const [from, to] of Object.entries(LEGACY_ATTRIBUTE_ALIASES)) {
    if (next[from] !== undefined) {
      next[to] = next[from] === true ? "" : next[from];
      delete next[from];
    }
  }
  if (typeof next.id === "string") {
    next.id = context.mapId(next.id);
  }
  const htmlFor = next.htmlFor ?? next.for;
  if (typeof htmlFor === "string") {
    next.htmlFor = context.mapId(htmlFor);
    delete next.for;
  }
  for (const [attribute, property] of ARIA_ID_REFS) {
    const value = next[attribute] ?? next[property];
    const ids = typeof value === "string" ? value.split(/\s+/u) : value;
    if (!Array.isArray(ids)) continue;
    next[attribute] = ids
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .map(context.mapId)
      .join(" ");
    delete next[property];
  }
  if (typeof next.href === "string") next.href = context.mapHref(next.href);
  if (Array.isArray(next.headers)) {
    next.headers = next.headers.map((value) =>
      typeof value === "string" ? context.mapId(value) : value,
    );
  } else if (typeof next.headers === "string") {
    next.headers = next.headers.split(/\s+/u).map(context.mapId).join(" ");
  }
}

function referenceNumber(node: Element): number {
  const data = node.data as { wikitext?: { number?: unknown } } | undefined;
  const number = data?.wikitext?.number;
  return typeof number === "number" ? number : 0;
}

/** 桥接任意 HAST 元素：语义组件接管对应容器，其余元素按 HTML 标签映射。 */
function TagBridge({ node, children, ...props }: BridgeProps): ReactElement {
  const context = useWikitextContext();
  const id = hastNodeId(node);
  const semantic = id ? context.semanticIndex.get(id) : undefined;
  const mapped: Record<string, unknown> = {
    ...props,
    ...sourceAttributes(context.sourceAttributes, context.snapshot, semantic),
  };
  mapProps(mapped, context);
  const origin = semantic?.origin;

  if (node && semantic) {
    const base = {
      ...mapped,
      snapshot: context.snapshot,
      hastNode: node,
      ...(origin ? { origin } : {}),
      children,
    };
    switch (semantic.type) {
      case "link": {
        const Link = context.semanticComponents.link;
        if (Link) {
          return createElement(Link, {
            ...base,
            node: semantic,
            target: semantic.target,
            kind: semantic.kind,
            external:
              semantic.kind !== "internal" ||
              (typeof mapped.href === "string" && isExternalHref(mapped.href)),
          });
        }
        break;
      }
      case "template":
      case "parserFunction": {
        const Template =
          semantic.type === "template"
            ? context.semanticComponents.template
            : context.semanticComponents.parserFunction;
        if (Template) {
          const displayName = semantic.type === "template" ? semantic.displayName : semantic.name;
          return createElement(Template, { ...base, node: semantic, displayName });
        }
        break;
      }
      case "argument": {
        const Argument = context.semanticComponents.argument;
        if (Argument) {
          return createElement(Argument, { ...base, node: semantic });
        }
        break;
      }
      case "file": {
        const File = context.semanticComponents.file;
        // 图片继承文件来源以便校验和定位，语义组件只接管外层文件。
        if (File && node.tagName !== "img") {
          return createElement(File, { ...base, node: semantic, name: semantic.name });
        }
        break;
      }
      case "reference": {
        const Reference = context.semanticComponents.reference;
        if (Reference && node.tagName === "sup") {
          return createElement(Reference, {
            ...base,
            node: semantic,
            number: referenceNumber(node),
          });
        }
        break;
      }
      case "extension": {
        const Extension = context.semanticComponents.extension;
        if (Extension && semantic.name !== "references") {
          return createElement(Extension, {
            ...base,
            node: semantic,
            name: semantic.name,
            block: semantic.block,
          });
        }
        break;
      }
      case "unknown": {
        const Unknown = context.semanticComponents.unknown;
        if (Unknown) {
          return createElement(Unknown, {
            ...base,
            node: semantic,
            parsedType: semantic.parserType,
            block: semantic.block,
          });
        }
        break;
      }
      case "table": {
        const Table = context.semanticComponents.table;
        if (Table) {
          return createElement(Table, { ...base, node: semantic });
        }
        break;
      }
      default:
        break;
    }
  }

  const Custom = node ? context.components[node.tagName] : undefined;
  if (Custom && node) {
    return createElement(
      Custom,
      {
        ...mapped,
        node,
        snapshot: context.snapshot,
        ...(semantic ? { semantic } : {}),
        ...(origin ? { origin } : {}),
      },
      children,
    );
  }
  return createElement(node?.tagName ?? "span", mapped, children);
}

/** 目录控件由库生成，不在源码 HTML 白名单内，也需要映射到当前实例的 ID。 */
const INTERNAL_BRIDGE_TAGS = ["input", "label"] as const;

export function createBridgeComponents(
  extraTags: readonly string[],
  components?: WikitextHtmlComponents,
): Partial<Components> {
  const tags = [
    ...WIKITEXT_TAG_NAMES,
    ...INTERNAL_BRIDGE_TAGS,
    ...extraTags,
    ...Object.keys(components ?? {}),
  ];
  return Object.fromEntries(tags.map((tag) => [tag, TagBridge]));
}
