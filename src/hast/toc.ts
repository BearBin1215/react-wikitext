import type { Element, ElementContent, Properties } from "hast";
import type { WikitextLabels } from "../ast/labels";
import type { WikitextHeadingInfo } from "../ast/model";
import { fragmentHref } from "./anchors";

/** MediaWiki 默认在标题数达到该值时自动生成目录。 */
export const TOC_AUTO_MIN_HEADINGS = 4;

/** 目录标记与列数只存入 HAST 元数据，不输出 DOM 属性。 */
export interface TocData {
  readonly marker: "explicit" | "toc";
  readonly columns?: 1 | 2 | 3;
}

interface TocEntry {
  readonly heading: WikitextHeadingInfo;
  readonly children: TocEntry[];
  number: string;
}

function textNode(value: string): ElementContent {
  return { type: "text", value };
}

function element(tagName: string, properties: Properties, children: ElementContent[]): Element {
  return { type: "element", tagName, properties, children };
}

function buildEntries(headings: readonly WikitextHeadingInfo[]): TocEntry[] {
  const roots: TocEntry[] = [];
  const stack: TocEntry[] = [];
  for (const heading of headings) {
    while (stack.length > 0 && stack[stack.length - 1]!.heading.level >= heading.level) {
      stack.pop();
    }
    const entry: TocEntry = { heading, children: [], number: "" };
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(entry);
    } else {
      roots.push(entry);
    }
    stack.push(entry);
  }
  return roots;
}

function assignNumbers(entries: readonly TocEntry[], prefix: string): void {
  for (const [index, entry] of entries.entries()) {
    entry.number = prefix ? `${prefix}.${index + 1}` : String(index + 1);
    assignNumbers(entry.children, entry.number);
  }
}

function tocEntryElement(entry: TocEntry, section: { value: number }): Element {
  section.value++;
  const depth = entry.number.split(".").length;
  const label: ElementContent[] = [
    element("span", { className: ["tocnumber"] }, [textNode(entry.number)]),
    textNode(" "),
    element("span", { className: ["toctext"] }, [textNode(entry.heading.text)]),
  ];
  const link: ElementContent =
    entry.heading.id === undefined
      ? element("span", {}, label)
      : element("a", { href: fragmentHref(entry.heading.id) }, label);
  return element(
    "li",
    {
      className: [`toclevel-${depth}`, `tocsection-${section.value}`],
    },
    [
      link,
      ...(entry.children.length > 0
        ? [
            element(
              "ul",
              { role: "list" },
              entry.children.map((child) => tocEntryElement(child, section)),
            ),
          ]
        : []),
    ],
  );
}

/** MediaWiki 1.43 目录标题与折叠控件的固定 id。 */
const TOC_ID = "toc";
const TOC_HEADING_ID = "mw-toc-heading";
const TOC_TOGGLE_ID = "toctogglecheckbox";
const TOC_TOGGLE_NAME_ID = "toctoggle-name";
const TOC_TOGGLE_LABEL_ID = "toctogglelabel";
const TOC_LIST_ID = "mw-toc-list";

/**
 * 根据最终标题列表生成目录。
 * 没有标题时返回 undefined；标题级别跳跃按最近层级嵌套。
 */
export function buildToc(
  headings: readonly WikitextHeadingInfo[],
  labels: WikitextLabels,
  columns: 1 | 2 | 3,
): Element | undefined {
  if (headings.length === 0) {
    return undefined;
  }
  const entries = buildEntries(headings);
  assignNumbers(entries, "");
  const section = { value: 0 };
  const toc = element(
    "div",
    {
      id: TOC_ID,
      className: ["toc", ...(columns > 1 ? [`wikitext-toc--columns-${columns}`] : [])],
      role: "navigation",
      ariaLabelledBy: [TOC_HEADING_ID],
    },
    [
      element(
        "input",
        {
          type: "checkbox",
          id: TOC_TOGGLE_ID,
          className: ["toctogglecheckbox"],
          style: "display:none",
          ariaLabelledBy: [TOC_TOGGLE_NAME_ID, TOC_TOGGLE_LABEL_ID],
          ariaControls: [TOC_LIST_ID],
        },
        [],
      ),
      element("div", { className: ["toctitle"] }, [
        element("h2", { id: TOC_HEADING_ID }, [textNode(labels.toc)]),
        element("span", { className: ["toctogglespan"] }, [
          element(
            "label",
            {
              id: TOC_TOGGLE_LABEL_ID,
              className: ["toctogglelabel"],
              htmlFor: [TOC_TOGGLE_ID],
              dataHide: labels.tocHide,
              dataShow: labels.tocShow,
            },
            [],
          ),
        ]),
        element("span", { id: TOC_TOGGLE_NAME_ID, className: ["toctoggleaccessible"] }, [
          textNode(labels.tocToggle),
        ]),
      ]),
      element(
        "ul",
        { id: TOC_LIST_ID, role: "list" },
        entries.map((entry) => tocEntryElement(entry, section)),
      ),
    ],
  );
  toc.data = { wikitextToc: { marker: "toc", columns } satisfies TocData };
  return toc;
}
