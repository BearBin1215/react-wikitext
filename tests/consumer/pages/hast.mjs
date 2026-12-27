function textContent(node) {
  return node.type === "text" ? node.value : (node.children ?? []).map(textContent).join("");
}

function* elements(node) {
  if (node.type === "element") yield node;
  for (const child of node.children ?? []) yield* elements(child);
}

export function summarize(root) {
  const nodes = [...elements(root)];
  const heading = nodes.find((node) => node.tagName === "h2");
  const paragraph = nodes.find((node) => node.tagName === "p");
  const link = nodes.find((node) => node.properties.className?.includes("wikitext-link"));
  const table = nodes.find((node) => node.tagName === "table");
  return {
    heading: heading && textContent(heading),
    paragraph: paragraph && textContent(paragraph),
    linkText: link && textContent(link),
    tableCells: table
      ? [...elements(table)].filter((node) => node.tagName === "td").map(textContent)
      : [],
  };
}
