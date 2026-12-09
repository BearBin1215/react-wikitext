const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export function normalizeText(text: string | null): string {
  return (text ?? "").replace(/[ \t\n\f\r]+/gu, " ").replace(/^ | $/gu, "");
}

/** `wikitext-` 前缀类名与 `new` 不参与比较。 */
export function structure(root: Node, indent = ""): string[] {
  const lines: string[] = [];
  for (const node of root.childNodes) {
    if (node.nodeType === ELEMENT_NODE) {
      const element = node as Element;
      const classes = [...element.classList].filter(
        (token) => !token.startsWith("wikitext-") && token !== "new",
      );
      // oxlint-disable-next-line unicorn/no-array-sort -- 测试与项目共用 ES2022 类型配置。
      classes.sort();
      lines.push(indent + [element.localName, ...classes].join("."));
      lines.push(...structure(element, indent + "  "));
    } else if (node.nodeType === TEXT_NODE) {
      const text = normalizeText(node.textContent);
      if (text) {
        lines.push(indent + "# " + text);
      }
    }
  }
  return lines;
}
