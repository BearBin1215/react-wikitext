import type { SyntaxRecord } from "../../syntax/model";
import { inheritsToc } from "../tocScope";
import type { NormalizeContext } from "./context";
import { childOfType, textSlice } from "./fields";

/** 提取可能携带页面开关的链接目标。纯文本目标无需再遍历。 */
export function switchTarget(node: SyntaxRecord): SyntaxRecord | undefined {
  const external = node.type === "ext-link" || node.type === "free-ext-link";
  if (!external && node.type !== "link" && node.type !== "file" && node.type !== "category")
    return undefined;
  const type = external ? "ext-link-url" : "link-target";
  const target = childOfType(node, type);
  if (target?.children.length === 1 && target.children[0]!.type === "text") return undefined;
  return target;
}

function isToc(node: SyntaxRecord): boolean {
  return (
    node.type === "double-underscore" &&
    typeof node.props.name === "string" &&
    node.props.name.toLowerCase() === "toc"
  );
}

/** 适配器可交付包含目录标记的完整地址，并用 tocPrefixEnd 指定可点击部分。 */
function splitBare(source: string, link: SyntaxRecord, toc: SyntaxRecord) {
  const field = link.children[0]!;
  const end = field.props.tocPrefixEnd;
  if (
    field.type !== "ext-link-url" ||
    typeof end !== "number" ||
    !Number.isInteger(end) ||
    end > toc.range[0]
  )
    return undefined;
  const index = field.children.findIndex(
    (part) => part.type === "text" && part.range[0] < end && part.range[1] >= end,
  );
  if (index < 0) return undefined;
  const last = field.children[index]!;
  const prefix = field.children.slice(0, index + 1);
  const suffix = field.children.slice(index + 1);
  if (last.range[1] > end) {
    prefix[index] = textSlice(source, last, last.range[0], end);
    suffix.unshift(textSlice(source, last, end, last.range[1]));
  }
  const range = [link.range[0], end] as const;
  suffix.unshift({ ...link, range, children: [{ ...field, range, children: prefix }] });
  return suffix;
}

/** 首个显式目录会切断目标。保留标签内已经识别的格式，括号、竖线和文件选项按原文显示。 */
function unwrapLink(source: string, link: SyntaxRecord, toc: SyntaxRecord): SyntaxRecord[] {
  if (link.type === "free-ext-link") {
    const split = splitBare(source, link, toc);
    if (split) return split;
  }
  const output: SyntaxRecord[] = [];
  let start = link.range[0];
  for (const field of link.children) {
    for (const part of field.children) {
      if (part.type === "unparsed-call") continue;
      if (start < part.range[0]) output.push(textSlice(source, link, start, part.range[0]));
      output.push(part);
      start = part.range[1];
    }
  }
  if (start < link.range[1]) output.push(textSlice(source, link, start, link.range[1]));
  return output;
}

/** 内置扫描器已按目录位置切开目标。适配器仍可交付完整链接，只复制需要拆分的祖先路径。 */
function firstToc(
  nodes: readonly SyntaxRecord[],
  context: NormalizeContext,
): readonly SyntaxRecord[] | undefined {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (isToc(node)) {
      context.explicitTocs.add(node);
      return nodes;
    }
    if (!node.children.length || !inheritsToc(node.type)) continue;
    const toc = switchTarget(node)?.children.find(isToc);
    if (toc) {
      context.explicitTocs.add(toc);
      if (typeof node.props.labelEnd === "number") {
        (context.literalLinkEnds ??= new Set()).add(node.props.labelEnd + 2);
      }
      return nodes.slice(0, i).concat(unwrapLink(context.source, node, toc), nodes.slice(i + 1));
    }
    const children = firstToc(node.children, context);
    if (!children) continue;
    const field = children === node.children ? node : { ...node, children };
    if (field.type === "image-parameter" || field.type === "link-text")
      context.explicitTocs.add(field);
    if (field === node) return nodes;
    const copy = nodes.slice();
    copy[i] = field;
    return copy;
  }
  return undefined;
}

/** 页面、诗文和每条引用分别识别第一个目录标记。实际生成目录的位置由准备阶段决定。 */
export function tocChildren(
  context: NormalizeContext,
  node: SyntaxRecord,
): readonly SyntaxRecord[] {
  return firstToc(node.children, context) ?? node.children;
}
