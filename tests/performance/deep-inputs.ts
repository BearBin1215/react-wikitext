import { Buffer } from "node:buffer";
import { flattenNodes, type WikitextSyntaxNode } from "react-wikitext/ast";
import type { WikitextParser } from "react-wikitext/parse";

// 固定静态名称观察编号，再分别改变动态名称的深度和内文长度。两组增长曲线共用最大样本。
export const deepInputCases = [
  ...[75, 150, 300].map((depth) => ({
    name: `deep-parameters-${depth}`,
    depth,
    innerChars: 1,
    source: "{{T|".repeat(depth) + "a" + "}}".repeat(depth),
    timed: depth === 150,
  })),
  ...(
    [
      [100, 10_000],
      [200, 10_000],
      [400, 10_000],
      [400, 5_000],
      [400, 2_500],
    ] as const
  ).map(([depth, innerChars]) => ({
    name: `deep-name-${depth}-${innerChars}`,
    depth,
    innerChars,
    // 长文本放入最内层实参，避免静态模板名超过站点标题的字节上限。
    source: "{{A ".repeat(depth - 1) + "{{A|" + "x ".repeat(innerChars / 2) + " }}".repeat(depth),
    timed: depth === 200,
  })),
];

/** 单次统计公开字段，计时不含遍历与 JSON 编码。长度按 UTF-16 码元，字节按 UTF-8。 */
export function measureDeepInput(parser: WikitextParser, input: (typeof deepInputCases)[number]) {
  const { name, depth, innerChars, source } = input;
  const { syntax } = parser.compile(source);
  const pending: WikitextSyntaxNode[] = [syntax];
  let syntaxNodes = 0;
  let syntaxIdChars = 0;
  let syntaxTemplateNameChars = 0;
  let syntaxNamePartChars = 0;
  let syntaxNamePartRanges = 0;
  let templates = 0;
  while (pending.length) {
    const node = pending.pop()!;
    syntaxNodes++;
    syntaxIdChars += node.id.length;
    if (node.type === "template") {
      templates++;
      if (typeof node.props.name === "string") {
        syntaxTemplateNameChars += node.props.name.length;
      }
    } else if (node.type === "template-name" && node.nameParts) {
      // 统计实际存储的字面串与区间数，避免把被引用的内层源码重复计入字段长度。
      for (const part of node.nameParts) {
        if (typeof part === "string") syntaxNamePartChars += part.length;
        else syntaxNamePartRanges++;
      }
    }
    pending.push(...node.children);
  }
  if (templates !== depth) {
    throw new Error(`${name} expected ${depth} nested templates, received ${templates}`);
  }

  const parsed = parser.parse(source);
  const nodes = flattenNodes(parsed.ast);
  let semanticIdChars = 0;
  let originSyntaxIdChars = 0;
  let semanticTemplateNameChars = 0;
  let displayNameChars = 0;
  for (const node of nodes) {
    semanticIdChars += node.id.length;
    originSyntaxIdChars += node.origin?.syntaxId?.length ?? 0;
    if (node.type === "template") {
      semanticTemplateNameChars += node.name.length;
      displayNameChars += node.displayName.length;
    }
  }
  return {
    name,
    depth,
    innerChars,
    sourceChars: source.length,
    syntaxNodes,
    syntaxIdChars,
    syntaxTemplateNameChars,
    syntaxNamePartChars,
    syntaxNamePartRanges,
    syntaxJsonBytes: Buffer.byteLength(JSON.stringify(syntax)),
    semanticNodes: nodes.length,
    semanticIdChars,
    originSyntaxIdChars,
    semanticTemplateNameChars,
    displayNameChars,
    parsedJsonBytes: Buffer.byteLength(JSON.stringify(parsed)),
  };
}
