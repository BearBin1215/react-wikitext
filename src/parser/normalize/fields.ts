import type { WikitextAttribute } from "../../core/html";
import type { SyntaxRecord } from "../../syntax/model";
import { decodeText } from "./text";
import type { NormalizeContext } from "./context";

export function syntaxAttributes(node: SyntaxRecord): readonly WikitextAttribute[] {
  return node.attributes.map(({ name, value }) => ({ name, value }));
}

/** 拼接可见文字。链接目标中的行为开关由页面单独处理，不属于目标。 */
export function syntaxText(node: SyntaxRecord | undefined): string {
  if (!node) {
    return "";
  }
  if (node.type === "text") {
    return typeof node.props.data === "string" ? node.props.data : "";
  }
  const target = node.type === "link-target" || node.type === "ext-link-url";
  let value = "";
  for (const child of node.children) {
    if (child.type === "comment" || (target && child.type === "double-underscore")) continue;
    value += syntaxText(child);
  }
  return value;
}

export function syntaxRaw(context: NormalizeContext, node: SyntaxRecord | undefined): string {
  return node ? context.source.slice(node.range[0], node.range[1]) : "";
}

/** 退回普通文字时，标点和未消费字段仍指向各自的原文。 */
export function textSlice(
  source: string,
  node: SyntaxRecord,
  start: number,
  end: number,
): SyntaxRecord {
  return {
    id: node.id,
    type: "text",
    range: [start, end],
    props: { data: source.slice(start, end) },
    attributes: [],
    children: [],
  };
}

/** 读取 token 的纯文本内容并做一次实体解码。 */
export function syntaxTextDecoded(node: SyntaxRecord | undefined): string {
  return decodeText(syntaxText(node));
}

export function childOfType(
  node: SyntaxRecord | undefined,
  type: string,
): SyntaxRecord | undefined {
  return node?.children.find((child) => child.type === type);
}

/** 静态名称由适配器提供。只有进入语义树的动态标题才需要拼出完整的未展开名称。 */
export function titleName(context: NormalizeContext, syntax: SyntaxRecord): string {
  if (typeof syntax.props.name === "string") return syntax.props.name;
  const parts = childOfType(
    syntax,
    syntax.type === "template" ? "template-name" : "link-target",
  )?.nameParts;
  if (!parts) return "";
  return parts
    .map((part) =>
      typeof part === "string" ? part : context.source.slice(...part).replace(/[\s_]+/gu, "_"),
    )
    .join("");
}

/** 优先使用站点提供的规范命名空间，兼容仅给出完整名称的适配器。 */
export function unqualifiedName(syntax: SyntaxRecord, name: string): string {
  const { namespace } = syntax.props;
  if (typeof namespace === "string") {
    return name.startsWith(namespace + ":") ? name.slice(namespace.length + 1) : name;
  }
  return syntax.type === "template"
    ? name.replace(/^(?:Template|File|Image|Category|Module):/iu, "")
    : name.replace(/^(?:File|Image):/iu, "");
}
