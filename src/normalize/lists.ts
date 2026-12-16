import type { WikitextNode, WikitextRange, WikitextSyntaxNode } from "../ast/model";
import { WikitextParseError } from "../ast/errors";
import type { NormalizeBlockBuilder, NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import {
  classifyHtmlTag,
  htmlTagName,
  isBlockHtmlStart,
  isClosingHtml,
  isSelfClosingHtml,
  trackBannedTag,
} from "./html";
import { normalizeHtmlBlock } from "./html-block";
import { normalizeTable } from "./tables";
import {
  enclosingOrigin,
  hasMeaningfulPieces,
  normalizeInlineSyntax,
  normalizeInlinePieces,
  trimInlinePieces,
  type InlinePiece,
} from "./inline";
import { isReferencesExtension, type EffectiveLines } from "./lines";
import { firstRangeEndingAfter, visibleSpans, type RemovedRange } from "./removed";
import { REFERENCE_PREFIX, type ReferencePrefix } from "../shared/referenceSpacing";

interface ListLine {
  readonly end: number;
  readonly contentStart: number;
  readonly chars: string;
  readonly referencePrefix?: string;
  readonly textPrefix: boolean;
  /** 列表前缀中不输出正文的节点也需要保留来源和语义。 */
  readonly leading: readonly WikitextSyntaxNode[];
  /** 本行之后、下一列表行之前的注释。 */
  readonly trailing: WikitextSyntaxNode[];
}

type VirtualItemTag = "li" | "dt" | "dd";
type VirtualBlockTag = "ul" | "ol" | "dl";

interface VirtualItem {
  readonly tag: VirtualItemTag;
  /** 只有子列表的项从子节点推导区间。 */
  range?: { start: number; end: number };
  readonly children: VirtualBlock[];
  leading?: WikitextNode[];
  referencePrefix?: ReferencePrefix;
  trailing?: WikitextNode[];
}

interface VirtualBlock {
  readonly tag: VirtualBlockTag;
  readonly items: VirtualItem[];
}

interface ListResult {
  readonly nodes: WikitextNode[];
  readonly endOffset: number;
}

function listTag(char: string): VirtualBlockTag {
  if (char === "*") {
    return "ul";
  }
  if (char === "#") {
    return "ol";
  }
  return "dl";
}

/** 行首与标记之间的语义节点不能随标记一起丢弃。 */
function prefixNodes(
  nodes: readonly WikitextSyntaxNode[],
  start: number,
  end: number,
): WikitextSyntaxNode[] {
  const result: WikitextSyntaxNode[] = [];
  for (let index = firstRangeEndingAfter(nodes, start); index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.range[0] >= end) break;
    if (
      node.type === "comment" ||
      node.type === "category" ||
      node.type === "double-underscore" ||
      isReferencesExtension(node)
    ) {
      result.push(node);
    }
  }
  return result;
}

function findDefinitionSeparator(
  source: string,
  nodes: readonly WikitextSyntaxNode[],
  start: number,
  end: number,
  textPrefix: boolean,
): WikitextRange | undefined {
  for (let index = firstRangeEndingAfter(nodes, start); index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.range[0] >= end) {
      break;
    }
    if (node.type === "dd") return node.range;
    // 隐藏标记后的前缀和分隔符可能同属普通文本。只检查顶层文本，跳过链接、URL 与标签属性。
    if (textPrefix && node.type === "text") {
      const from = Math.max(start, node.range[0]);
      const colon = source.slice(from, Math.min(end, node.range[1])).indexOf(":");
      if (colon >= 0) return [from + colon, from + colon + 1];
    }
  }
  return undefined;
}

/** 表格与块级 HTML 单独输出；块级标签在列表项行尾闭合。 */
function lineContent(
  context: NormalizeContext,
  nodes: readonly WikitextSyntaxNode[],
  range: { readonly start: number; readonly end: number },
  depth: number,
  buildBlocks: NormalizeBlockBuilder,
  removed: readonly RemovedRange[],
): WikitextNode[] {
  const children: WikitextNode[] = [];
  const banned: string[] = [];
  let pieces: InlinePiece[] = [];
  let consumed = range.start;
  const flush = (trimEnd: boolean): void => {
    const trimmed = trimInlinePieces(context, pieces, {
      start: children.length === 0,
      end: trimEnd,
    });
    pieces = [];
    if (hasMeaningfulPieces(trimmed)) {
      children.push(...normalizeInlinePieces(context, trimmed, { depth, limit: range.end }));
    }
  };
  const pushText = (node: WikitextSyntaxNode, from: number, to: number): void => {
    for (const [start, end] of visibleSpans(from, to, removed)) {
      pieces.push({
        kind: "syntax",
        syntax: node,
        text: context.source.slice(start, end),
        start,
      });
    }
  };

  for (let index = firstRangeEndingAfter(nodes, range.start); index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.range[0] >= range.end) {
      break;
    }
    if (node.range[1] <= consumed) {
      continue;
    }
    if (node.type === "text" || node.type === "list" || node.type === "dd") {
      // 标记 token 自带尾随空白；前缀正则只消费 ASCII 空白，
      // 其余（如 U+3000）仍属于列表项内容，不能随标记一起丢弃。
      const from = Math.max(node.range[0], consumed);
      const to = Math.min(range.end, node.range[1]);
      if (to > from) {
        pushText(node, from, to);
      }
      continue;
    }
    if (node.type === "table" && node.range[0] === range.start && node.range[1] <= range.end) {
      children.push(normalizeTable(context, node, buildBlocks, depth + 1));
      consumed = node.range[1];
      continue;
    }
    if (node.type === "html") {
      const tag = htmlTagName(node);
      if (classifyHtmlTag(tag) === "banned") {
        trackBannedTag(banned, tag, isClosingHtml(node), isSelfClosingHtml(node));
      }
    }
    if (banned.length === 0 && node.range[0] >= consumed && isBlockHtmlStart(node)) {
      const result = normalizeHtmlBlock(context, nodes, index, depth, buildBlocks, range.end);
      if (result.endOffset <= range.end) {
        flush(false);
        children.push(result.node);
        consumed = result.closed ? result.endOffset : range.end;
        continue;
      }
    }
    if (node.range[0] >= consumed) {
      pieces.push({ kind: "syntax", syntax: node });
    }
  }

  flush(true);
  return children;
}

function assertDepth(context: NormalizeContext, depth: number): void {
  if (depth > context.maxDepth) {
    throw new WikitextParseError(
      "SOURCE_TOO_COMPLEX",
      `Block nesting depth exceeds the limit of ${context.maxDepth}.`,
    );
  }
}

function buildBlock(
  context: NormalizeContext,
  block: VirtualBlock,
  nodes: readonly WikitextSyntaxNode[],
  depth: number,
  buildBlocks: NormalizeBlockBuilder,
  removed: readonly RemovedRange[],
): WikitextNode {
  assertDepth(context, depth);
  const children: WikitextNode[] = block.items.map((item) => {
    const content: WikitextNode[] = [...(item.leading ?? [])];
    if (item.range) {
      content.push(...lineContent(context, nodes, item.range, depth, buildBlocks, removed));
    }
    for (const child of item.children) {
      content.push(buildBlock(context, child, nodes, depth + 1, buildBlocks, removed));
    }
    content.push(...(item.trailing ?? []));
    const origin = item.range
      ? { range: [item.range.start, item.range.end] as WikitextRange }
      : enclosingOrigin(content);
    const type =
      item.tag === "li"
        ? "listItem"
        : item.tag === "dt"
          ? "definitionTerm"
          : "definitionDescription";
    return {
      type,
      id: "",
      children: content,
      ...(item.referencePrefix ? { data: { [REFERENCE_PREFIX]: item.referencePrefix } } : {}),
      ...(origin ? nodeLocation(context, { origin }) : {}),
    };
  });

  const origin = enclosingOrigin(children);
  const location = origin ? nodeLocation(context, { origin }) : {};
  if (block.tag === "dl") {
    return {
      type: "definitionList",
      id: "",
      children,
      ...location,
    };
  }
  return {
    type: "list",
    id: "",
    ordered: block.tag === "ol",
    children,
    ...location,
  };
}

export function normalizeList(
  context: NormalizeContext,
  node: WikitextSyntaxNode,
  nodes: readonly WikitextSyntaxNode[],
  buildBlocks: NormalizeBlockBuilder,
  lines: EffectiveLines,
  limit: number,
  blockDepth: number,
): ListResult {
  const { removed } = lines;
  const collected: ListLine[] = [];
  let pendingComments: WikitextSyntaxNode[] = [];
  let endOffset = node.range[0];
  for (let offset = endOffset; offset < limit;) {
    const line = lines.at(offset);
    const { listPrefix, listStart, contentStart, table } = line;
    // 表格缩进自成一组，结束标记同行的后缀仍属于最内层 dd。
    if (table && collected.length > 0) break;
    const end = table ? lines.at(table.range[1]).end : line.end;
    offset = Math.min(end + 1, limit);
    if (line.commentOnly) {
      // 只有下一个列表项确实存在时才消费中间的注释行。
      pendingComments.push(...prefixNodes(nodes, line.start, line.end));
      continue;
    }
    if (!listPrefix) break;
    collected.at(-1)?.trailing.push(...pendingComments);
    pendingComments = [];
    collected.push({
      end,
      contentStart,
      chars: listPrefix.trimEnd(),
      textPrefix: listStart?.type !== "list" && listStart?.type !== "dd",
      referencePrefix: listStart && isReferencesExtension(listStart) ? listPrefix : undefined,
      // 第一行标记前的节点已由块级主循环处理。
      leading: prefixNodes(nodes, Math.max(line.start, node.range[0]), contentStart),
      trailing: [],
    });
    endOffset = offset;
    if (table) break;
  }

  const roots: VirtualBlock[] = [];
  // 前缀深度用于比较源码，栈只保存仍然打开的实际列表。嵌套释义可能先于前缀回退而闭合。
  const stack: Array<{ level: number; block: VirtualBlock; item: VirtualItem }> = [];
  let previousPrefix = "";
  let openTerm = -1;

  for (const line of collected) {
    const { chars } = line;
    assertDepth(context, blockDepth + chars.length);
    const normalizedPrefix = chars.replace(/;/gu, ":");
    // 同层的 dt/dd 共享 dl。层级变化时，MediaWiki 用原始前缀与上次规范化前缀比较。
    let common = normalizedPrefix === previousPrefix ? chars.length : 0;
    while (common < chars.length && chars[common] === previousPrefix[common]) common++;
    while (stack.length && stack.at(-1)!.level > common) {
      if (stack.pop()!.block.tag === "dl") openTerm = -1;
    }

    let contentStart = line.contentStart;
    let firstItem: VirtualItem | undefined;
    let literalSeparator: string | undefined;
    let levels = 0;
    const separator = chars.includes(";")
      ? findDefinitionSeparator(context.source, nodes, contentStart, line.end, line.textPrefix)
      : undefined;
    const append = (char: string, level?: number): void => {
      const tag = listTag(char);
      const item: VirtualItem = {
        tag: char === ";" ? "dt" : char === ":" ? "dd" : "li",
        children: [],
      };
      if (level !== undefined) {
        const block: VirtualBlock = { tag, items: [item] };
        (stack.at(-1)?.item.children ?? roots).push(block);
        stack.push({ level, block, item });
      } else {
        // BlockLevelPass 的 nextItem 会闭合仍打开的 dt，包括其内部由 `:` 打开的子列表。
        if (tag === "dl" && openTerm >= 0) stack.length = openTerm + 1;
        const parent = stack.at(-1)!;
        parent.block.items.push(item);
        parent.item = item;
        if (tag === "dl") openTerm = -1;
      }
      if (char === ";") openTerm = stack.length - 1;
    };

    // 在首个新开的词条或同层续写的词条处分拆，后续子列表直接挂在释义下。
    const addItem = (char: string, level?: number): void => {
      append(char, level);
      if (char !== ";" || firstItem || !separator) return;
      firstItem = stack.at(-1)!.item;
      firstItem.range = { start: contentStart, end: separator[0] };
      if (line.referencePrefix) {
        let [left, right] = separator;
        while (left > contentStart && /[ \t]/u.test(context.source[left - 1]!)) left--;
        while (right < line.end && /[ \t]/u.test(context.source[right]!)) right++;
        literalSeparator = context.source.slice(left, right);
        levels = chars.length - (level ?? chars.length);
      }
      append(":");
      contentStart = separator[1];
    };
    if (common === chars.length) {
      addItem(chars[common - 1]!);
    } else {
      if (openTerm >= 0 && chars[common - 1] === ":") append(":");
      for (let depth = common; depth < chars.length; depth++) {
        addItem(chars[depth]!, depth + 1);
      }
    }
    const lastItem = stack.at(-1)!.item;
    lastItem.range = { start: contentStart, end: line.end };
    if (line.leading.length > 0) {
      const head = firstItem ?? lastItem;
      head.leading = normalizeInlineSyntax(context, line.leading, { depth: blockDepth, limit });
      if (line.referencePrefix) {
        head.referencePrefix = {
          prefix: line.referencePrefix,
          levels,
          ...(literalSeparator && { separator: literalSeparator }),
        };
      }
    }
    if (line.trailing.length > 0) {
      lastItem.trailing = normalizeInlineSyntax(context, line.trailing, {
        depth: blockDepth,
        limit,
      });
    }
    previousPrefix = normalizedPrefix;
  }

  return {
    nodes: roots.map((block) =>
      buildBlock(context, block, nodes, blockDepth, buildBlocks, removed),
    ),
    endOffset,
  };
}
