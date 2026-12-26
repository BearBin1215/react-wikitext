import type { WikitextAttribute, WikitextSyntaxNode } from "../ast/model";
import { decodeText } from "./text";
import type { NormalizeContext } from "./context";

export function syntaxAttributes(node: WikitextSyntaxNode): readonly WikitextAttribute[] {
  return node.attributes.map(({ name, value }) => ({ name, value }));
}

/** 拼接 token 子树中纯文本节点的 data；其他标记子节点忽略。 */
export function syntaxText(node: WikitextSyntaxNode | undefined): string {
  if (!node) {
    return "";
  }
  if (node.type === "text") {
    return typeof node.props.data === "string" ? node.props.data : "";
  }
  return node.children.map((child) => (child.type === "comment" ? "" : syntaxText(child))).join("");
}

export function syntaxRaw(context: NormalizeContext, node: WikitextSyntaxNode | undefined): string {
  return node ? context.source.slice(node.range[0], node.range[1]) : "";
}

/** 读取 token 的纯文本内容并做一次实体解码。 */
export function syntaxTextDecoded(node: WikitextSyntaxNode | undefined): string {
  return decodeText(syntaxText(node));
}

export function splitTarget(target: string): { page?: string; fragment?: string } {
  // 分隔符可以被编码。保留字段中的其余转义，展示和本地导航时只解码一次。
  const hash = /#|%23/u.exec(target);
  if (!hash) {
    return target ? { page: target } : {};
  }
  const page = target.slice(0, hash.index);
  const fragment = target.slice(hash.index + hash[0].length);
  return {
    ...(page ? { page } : {}),
    ...(fragment ? { fragment } : {}),
  };
}

export function childOfType(
  node: WikitextSyntaxNode | undefined,
  type: string,
): WikitextSyntaxNode | undefined {
  return node?.children.find((child) => child.type === type);
}

/** 优先使用站点提供的规范命名空间，兼容仅给出完整名称的适配器。 */
export function unqualifiedName(syntax: WikitextSyntaxNode): string {
  const { name, namespace } = syntax.props;
  if (typeof name !== "string") return "";
  if (typeof namespace === "string") {
    return name.startsWith(namespace + ":") ? name.slice(namespace.length + 1) : name;
  }
  return syntax.type === "template"
    ? name.replace(/^(?:Template|File|Image|Category|Module):/iu, "")
    : name.replace(/^(?:File|Image):/iu, "");
}
