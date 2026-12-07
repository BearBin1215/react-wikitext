import type { Element, ElementContent } from "hast";
import type { WikitextLabels } from "../ast/labels";
import type { WikitextDiagnosticCode, WikitextExtension, WikitextReference } from "../ast/model";
import {
  classNames,
  element,
  mark,
  REFERENCE_STATE,
  reportDegrade,
  sourceOf,
  textNode,
  type BuildContext,
  type ReferenceEntry,
  type ReferenceGroupState,
  type ReferenceState,
} from "./primitives";
import {
  REFERENCE_COLUMNS_CLASS,
  REFERENCE_GROUP_PROPERTY,
  REFERENCE_LIST_CLASS,
  REFERENCE_SECTION_CLASS,
  REFERENCE_TEXT_CLASS,
  REFERENCE_WRAP_CLASS,
  referenceGroupName,
  referenceNoteId,
} from "./references";

type CiteNode = WikitextReference | WikitextExtension;

interface ReferenceParameters {
  readonly name: string | undefined;
  readonly follow: string | undefined;
  readonly direction: string | undefined;
}

function attribute(node: CiteNode, name: string): string | undefined {
  const found = node.attributes.find((item) => item.name === name);
  return found ? (found.value ?? "").trim() : undefined;
}

/** 比较定义时保留实体的写法和空白，避免把不同源码误判为同一份定义。 */
function definitionSource(context: BuildContext, node: WikitextReference): string {
  const source = sourceOf(context, node);
  return (
    /^<ref\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*)<\/ref\s*>$/iu.exec(source)?.[1] ?? node.raw ?? ""
  );
}

function hasContent(node: WikitextReference): boolean {
  return (node.raw ?? "").trim() !== "" || node.children.length > 0;
}

function message(
  context: BuildContext,
  key: keyof WikitextLabels,
  parameters: Readonly<Record<string, string>> = {},
): string {
  return context.labels[key].replace(
    /\{(\w+)\}/gu,
    (placeholder, name: string) => parameters[name] ?? placeholder,
  );
}

function errorElement(context: BuildContext, text: string, node?: CiteNode): Element {
  return element(
    "span",
    { className: ["error", "mw-ext-cite-error", "wikitext-reference-error"] },
    [textNode(context.labels.referenceError + ": " + text)],
    node,
  );
}

function invalid(
  context: BuildContext,
  node: CiteNode,
  text: string,
  code: WikitextDiagnosticCode = "REFERENCE_INVALID",
): Element {
  reportDegrade(context, node, code, text);
  return errorElement(context, text, node);
}

function referenceGroup(state: ReferenceState, name: string): ReferenceGroupState {
  let group = state.groups.get(name);
  if (!group) {
    group = { name, entries: [], namedEntries: new Map(), orphans: [] };
    state.groups.set(name, group);
  }
  return group;
}

function invalidParameter(context: BuildContext, node: CiteNode, parameter: string): string {
  return message(context, "referenceInvalidParameter", {
    tag: node.type === "reference" ? "<ref>" : "<references>",
    parameter,
  });
}

function referenceParameters(
  context: BuildContext,
  node: WikitextReference,
): ReferenceParameters | string {
  const unknown = node.attributes.find(
    (item) => !["name", "group", "follow", "dir", "extends"].includes(item.name),
  );
  if (unknown) {
    return invalidParameter(context, node, unknown.name);
  }
  const name = node.name?.trim() || undefined;
  const follow = attribute(node, "follow") || undefined;
  const extendsName = attribute(node, "extends");
  for (const [key, value] of [
    ["name", name],
    ["follow", follow],
    ["extends", extendsName],
  ] as const) {
    if (value && (/^\d+$/u.test(value) || key === "extends")) {
      return invalidParameter(context, node, key);
    }
  }
  const direction = attribute(node, "dir")?.toLowerCase();
  if (direction !== undefined && direction !== "ltr" && direction !== "rtl") {
    return invalidParameter(context, node, "dir");
  }
  if (follow && name) {
    return invalidParameter(context, node, "follow");
  }
  return { name, follow, direction };
}

function referenceSup(
  context: BuildContext,
  entry: ReferenceEntry,
  node: WikitextReference,
): Element {
  const label = entry.group ? entry.group + " " + entry.number : String(entry.number);
  const sup = element(
    "sup",
    {
      className: ["reference", "wikitext-ref"],
      dataNodeId: node.id,
    },
    [
      element(
        "a",
        {
          className: ["wikitext-ref__link"],
          href: "#" + referenceNoteId(entry),
          ariaLabel: context.labels.reference + " " + label,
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
      ...mark(node).wikitext,
      number: entry.number,
      key: entry.key,
      ...(entry.name ? { name: entry.name } : {}),
      ...(entry.group ? { group: entry.group } : {}),
      occurrence: entry.markers.length + 1,
    },
  };
  return sup;
}

function setDefinition(
  context: BuildContext,
  entry: ReferenceEntry,
  node: WikitextReference,
  source?: string,
): boolean {
  if (entry.definition) {
    const previous = [
      definitionSource(context, entry.definition),
      ...entry.continuations.map((part) => definitionSource(context, part)),
    ].join(" ");
    if (previous !== (source ?? definitionSource(context, node))) {
      const text = message(context, "referenceDuplicateDefinition", { name: entry.name ?? "" });
      reportDegrade(context, node, "REFERENCE_DUPLICATE_DEFINITION", text);
      entry.warning ??= errorElement(context, text);
    }
    return false;
  }
  entry.definition = node;
  return true;
}

/** 收集本批引用；每次出现保留自己的语义来源。 */
export function referenceElement(context: BuildContext, node: WikitextReference): Element | null {
  const state = context[REFERENCE_STATE];
  const parameters = referenceParameters(context, node);
  if (typeof parameters === "string") {
    return invalid(context, node, parameters);
  }
  const { name, follow, direction } = parameters;
  const raw = definitionSource(context, node);
  // 与 Cite 的嵌套检查一致，忽略注释和完整标签包裹的源码（如 nowiki）。
  const unwrapped = raw.replace(/<(\w+)\b[^>]*>.*?<\/\1\s*>|<!--[\s\S]*?-->/gsu, "");
  if (state.buildingList || /<ref(?:erences)?\b[^>]*>/iu.test(unwrapped)) {
    return invalid(context, node, message(context, "referenceNested"));
  }
  const hasBody = hasContent(node);
  if (!name && !hasBody) {
    return invalid(context, node, message(context, "referenceEmpty"), "REFERENCE_MISSING_CONTENT");
  }
  const group = referenceGroup(state, referenceGroupName(node.group));
  if (follow) {
    const target = group.namedEntries.get(follow);
    if (target) {
      if (hasBody) {
        if (target.definition) {
          target.continuations.push(node);
        } else {
          target.definition = node;
        }
      }
    } else {
      // 未找到前文目标时保留独立续文，不产生上标，也不占用显示编号。
      state.nextKey++;
      group.orphans.push(node);
    }
    return null;
  }
  let entry = name === undefined ? undefined : group.namedEntries.get(name);
  if (!entry) {
    entry = {
      firstUse: node,
      number: group.entries.length + 1,
      group: group.name,
      key: ++state.nextKey,
      ...(name === undefined ? {} : { name }),
      markers: [],
      continuations: [],
      direction,
    };
    group.entries.push(entry);
    if (name !== undefined) {
      group.namedEntries.set(name, entry);
    }
  }
  if (entry.direction && direction && entry.direction !== direction) {
    const text = invalidParameter(context, node, "dir");
    reportDegrade(context, node, "REFERENCE_INVALID", text);
    entry.warning ??= errorElement(context, text);
  }
  if (hasBody && setDefinition(context, entry, node, raw)) {
    entry.direction = direction;
  }
  const sup = referenceSup(context, entry, node);
  entry.markers.push(sup);
  return sup;
}

function renderSection(
  context: BuildContext,
  group: ReferenceGroupState,
  responsive: boolean,
): Element {
  const state = context[REFERENCE_STATE];
  state.buildingList = true;
  try {
    const items: ElementContent[] = group.orphans.map((node) => {
      const item = element("li", { className: ["wikitext-references__continuation"] }, [
        element(
          "span",
          { className: [REFERENCE_TEXT_CLASS] },
          context.convertChildren(node.children),
        ),
      ]);
      item.data = {
        wikitext: { id: "", type: "reference-continuation", name: attribute(node, "follow") },
      };
      return item;
    });
    for (const entry of group.entries) {
      const title = [
        entry.definition?.raw ?? "",
        ...entry.continuations.map((node) => node.raw ?? ""),
      ].join(" ");
      for (const marker of entry.markers) {
        marker.properties.title = title;
      }
      let content: ElementContent[];
      if (!entry.definition) {
        const text = message(context, "referenceMissingContent", { name: entry.name ?? "" });
        content = [invalid(context, entry.firstUse, text, "REFERENCE_MISSING_CONTENT")];
      } else {
        const children = context.convertChildren(entry.definition.children);
        for (const continuation of entry.continuations) {
          children.push(textNode(" "), ...context.convertChildren(continuation.children));
        }
        if (entry.warning) {
          children.push(textNode(" "), entry.warning);
        }
        content = [element("span", { className: [REFERENCE_TEXT_CLASS] }, children)];
      }
      const item = element(
        "li",
        {
          ...(group.orphans.length > 0 ? { value: String(entry.number) } : {}),
          className: classNames(
            "wikitext-references__item",
            ...(entry.direction ? ["mw-cite-dir-" + entry.direction] : []),
          ),
        },
        content,
      );
      // 列表编号会在下一批重置；全局 key 才能在恢复和插件重排后识别对应上标。
      item.data = {
        wikitext: {
          type: "reference-note",
          id: "",
          generated: true,
          key: entry.key,
          number: entry.number,
          ...(entry.name ? { name: entry.name } : {}),
          ...(entry.group ? { group: entry.group } : {}),
        },
      };
      items.push(item);
    }
    const list = element(
      "ol",
      {
        className: classNames(
          "references",
          REFERENCE_LIST_CLASS,
          ...(!responsive ? [REFERENCE_SECTION_CLASS] : []),
        ),
        ...(!responsive
          ? {
              role: "doc-endnotes",
              [REFERENCE_GROUP_PROPERTY]: group.name,
            }
          : {}),
      },
      items,
    );
    return responsive
      ? element(
          "div",
          {
            className: classNames(
              REFERENCE_WRAP_CLASS,
              REFERENCE_SECTION_CLASS,
              ...(group.entries.length + group.orphans.length > 10
                ? [REFERENCE_COLUMNS_CLASS]
                : []),
            ),
            role: "doc-endnotes",
            [REFERENCE_GROUP_PROPERTY]: group.name,
          },
          [list],
        )
      : list;
  } finally {
    state.buildingList = false;
  }
}

/** 在标记位置消费本组已收集的引用；后续同名引用属于新的批次。 */
export function referenceList(context: BuildContext, list: WikitextExtension): Element[] {
  const state = context[REFERENCE_STATE];
  if (state.buildingList) {
    return [invalid(context, list, message(context, "referenceNested"))];
  }
  const unknown = list.attributes.find((item) => !["group", "responsive"].includes(item.name));
  if (unknown) {
    return [invalid(context, list, invalidParameter(context, list, unknown.name))];
  }
  const groupName = attribute(list, "group") ?? "";
  const group = state.groups.get(groupName);
  const errors: Element[] = [];
  for (const node of list.children) {
    if (node.type !== "reference") {
      continue;
    }
    const parameters = referenceParameters(context, node);
    if (typeof parameters === "string") {
      errors.push(invalid(context, node, parameters, "REFERENCE_INVALID_DEFINITION"));
      continue;
    }
    const name = parameters.name ?? "";
    const nodeGroup = referenceGroupName(node.group ?? groupName);
    const entry = group?.namedEntries.get(name);
    const validation =
      nodeGroup !== groupName
        ? message(context, "referenceGroupMismatch", { name, group: nodeGroup })
        : !name
          ? invalidParameter(context, node, "name")
          : !hasContent(node)
            ? message(context, "referenceMissingContent", { name })
            : !entry
              ? message(context, "referenceListUnused", { name })
              : undefined;
    if (validation !== undefined) {
      errors.push(invalid(context, node, validation, "REFERENCE_INVALID_DEFINITION"));
    } else if (entry) {
      setDefinition(context, entry, node);
    }
  }
  const output: Element[] = [];
  if (group) {
    output.push(renderSection(context, group, attribute(list, "responsive") !== "0"));
    state.groups.delete(groupName);
  }
  if (errors.length > 0) {
    const children: ElementContent[] = [];
    for (const error of errors) {
      if (children.length > 0) {
        children.push(element("br", {}, []));
      }
      children.push(error);
    }
    output.push(element("p", { className: ["wikitext-paragraph"] }, children));
  }
  return output;
}

/** 未显式输出的组在正文末尾显示，适用于独立片段和预览。 */
export function remainingReferences(context: BuildContext): Element[] {
  return [...context[REFERENCE_STATE].groups.values()].map((group) =>
    renderSection(context, group, true),
  );
}
