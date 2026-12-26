import type { WikitextAttribute, SyntaxRecord } from "../ast/model";
import { decodeText } from "./text";
import type { NormalizeContext } from "./context";

export function syntaxAttributes(node: SyntaxRecord): readonly WikitextAttribute[] {
  return node.attributes.map(({ name, value }) => ({ name, value }));
}

/** 拼接 token 子树中纯文本节点的 data；其他标记子节点忽略。 */
export function syntaxText(node: SyntaxRecord | undefined): string {
  if (!node) {
    return "";
  }
  if (node.type === "text") {
    return typeof node.props.data === "string" ? node.props.data : "";
  }
  return node.children.map((child) => (child.type === "comment" ? "" : syntaxText(child))).join("");
}

export function syntaxRaw(context: NormalizeContext, node: SyntaxRecord | undefined): string {
  return node ? context.source.slice(node.range[0], node.range[1]) : "";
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
