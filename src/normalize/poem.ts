import type { WikitextAttribute, WikitextNode, WikitextSyntaxNode } from "../ast/model";
import type { NormalizeContext } from "./context";
import { nodeLocation } from "./context";
import { normalizeInlinePieces, trimInlinePieces, type InlinePiece } from "./inline";
import { SYNTAX_ONLY_TYPES } from "./syntax-types";
import { splitTextLines } from "./text";

/** Poem 扩展的缩进 span class，与 MediaWiki 一致。 */
const INDENT_CLASS = "mw-poem-indented";

/**
 * 行首冒号缩进或行首空格。
 * MediaWiki 的 `/^(:++)(.+)$/m` 使用占有量词，冒号串之后的第一个字符不能是冒号，
 * 且冒号后必须还有内容；行首空格换成不换行空格。
 */
const LINE_INDENT = /^(:+)(?=[^:])|^( +)/u;

/** 行首四个以上短横线；其后的换行不再转成 `<br>`。 */
const HR_LINE = /^----/u;

/**
 * 诗内按原文输出的 token：标题、表格与列表标记在诗内不进入块级归一化，
 * 与 MediaWiki 不识别诗内标题的行为一致；表格与列表的块级结构由路线图记录为已知差异。
 */
const RAW_TYPES = new Set(["text", "heading", "table", "list", "dd"]);

/** 诗行：`br` 表示本行之后的换行是否转成 `<br>`。 */
interface PoemLine {
  readonly start: number;
  readonly end: number;
  readonly br: boolean;
}

/**
 * 按 MediaWiki Poem 扩展的规则切分内部原文：
 * 去掉内容开头与结尾的一个换行，其余换行转成 `<br>`，
 * 但紧跟在 `----` 行之后的换行不转。
 */
function poemLines(
  context: NormalizeContext,
  inner: WikitextSyntaxNode,
  limit: number,
): PoemLine[] {
  const { source } = context;
  let start = inner.range[0];
  let end = Math.min(inner.range[1], limit);
  if (source[start] === "\n") {
    start += 1;
  }
  if (end > start && source[end - 1] === "\n") {
    end -= 1;
  }
  return splitTextLines(source.slice(start, end), start).map((line) => ({
    start: line.start,
    end: line.start + line.text.length,
    br: line.hasNewline && !HR_LINE.test(line.text),
  }));
}

/** 行首冒号缩进：把本行剩余内容包进 `mw-poem-indented` span。 */
function indentedSpan(
  context: NormalizeContext,
  level: number,
  children: readonly WikitextNode[],
  line: PoemLine,
): WikitextNode {
  const attributes: WikitextAttribute[] = [
    { name: "class", value: INDENT_CLASS },
    { name: "style", value: `display: inline-block; margin-inline-start: ${level}em;` },
  ];
  return {
    type: "htmlElement",
    id: "",
    tag: "span",
    attributes,
    selfClosing: false,
    block: false,
    children: [...children],
    ...nodeLocation(context, { origin: { range: [line.start, line.end] } }),
  };
}

/**
 * Poem 扩展的内容：按 MediaWiki 的顺序先处理行首冒号缩进、换行与行首空格，
 * 再把内部原文按 wikitext 解析，因此链接、引号与引用都能正常渲染。
 * @param context 归一化上下文。
 * @param inner `ext-inner` 语法节点。
 * @param depth 当前块级深度。
 * @param limit 当前内容的源码上界。
 */
export function poemChildren(
  context: NormalizeContext,
  inner: WikitextSyntaxNode,
  depth: number,
  limit: number,
): WikitextNode[] {
  const { source } = context;
  const children = inner.children;
  const lines = poemLines(context, inner, limit);
  const pieces: InlinePiece[] = [];
  let index = 0;

  for (const line of lines) {
    const indent = LINE_INDENT.exec(source.slice(line.start, line.end));
    const indentLevel = indent?.[1]?.length ?? 0;
    const spaces = indent?.[2]?.length ?? 0;
    let contentStart = line.start;
    if (indentLevel > 0) {
      contentStart = line.start + indentLevel;
    } else if (spaces > 0) {
      pieces.push({ kind: "generated", text: "\u00a0".repeat(spaces) });
      contentStart = line.start + spaces;
    }

    const linePieces: InlinePiece[] = [];
    while (index < children.length) {
      const child = children[index]!;
      if (child.range[0] >= line.end) {
        break;
      }
      if (RAW_TYPES.has(child.type)) {
        const from = Math.max(contentStart, child.range[0]);
        const to = Math.min(line.end, child.range[1]);
        if (to > from) {
          linePieces.push({
            kind: "syntax",
            syntax: child,
            text: source.slice(from, to),
            start: from,
          });
        }
        if (child.range[1] > line.end) {
          // 跨行节点：下一行继续输出它的剩余部分。
          break;
        }
        index++;
        continue;
      }
      if (child.range[0] < contentStart || SYNTAX_ONLY_TYPES.has(child.type)) {
        // 行首变换已消费的标记或纯语法标记不进入正文。
        index++;
        continue;
      }
      if (child.type === "hr") {
        linePieces.push({
          kind: "node",
          node: { type: "thematicBreak", id: "", ...nodeLocation(context, { syntax: child }) },
        });
        index++;
        continue;
      }
      linePieces.push({ kind: "syntax", syntax: child });
      index++;
    }

    if (indentLevel > 0) {
      // 缩进 span 直接包裹冒号之后的原文，不裁剪其中的空白。
      const content = normalizeInlinePieces(context, linePieces, {
        depth,
        limit,
        quoteLinesEnd: false,
      });
      pieces.push({ kind: "node", node: indentedSpan(context, indentLevel, content, line) });
    } else {
      pieces.push(...linePieces);
    }
    if (line.br) {
      // MediaWiki 把换行替换成 `<br />` 加一个换行符，换行符留在内容里。
      pieces.push({ kind: "node", node: { type: "lineBreak", id: "" } });
      pieces.push({ kind: "generated", text: "\n" });
    }
  }

  // 换行在解析前已换成 `<br>`，引号状态因此跨越诗行。
  return normalizeInlinePieces(context, trimInlinePieces(context, pieces), {
    depth,
    limit,
    quoteLinesEnd: false,
  });
}
