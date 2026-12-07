import { WikitextParseError } from "../ast/errors";
import { DEFAULT_MAX_DEPTH, DEFAULT_MAX_SYNTAX_NODES } from "../ast/limits";
import {
  type WikitextPrimitive,
  type WikitextRange,
  type WikitextSyntaxNode,
  type WikitextSyntaxRoot,
} from "../ast/model";
import { createPositionIndex, type PositionIndex } from "../ast/position";
import { extractAttributes, toSyntaxAttributes } from "./attributes";
import { type TokenLike } from "./loadParser";

const PROP_KEYS = [
  "name",
  "data",
  "level",
  "bold",
  "italic",
  "anon",
  "modifier",
  "closed",
  "closing",
  "selfClosing",
  "subtype",
  "extension",
] as const;

/** 构造源码语法树时使用的预算；缺省值用于直接调用构造器的场景。 */
interface BuildSyntaxLimits {
  /** 语法树节点数上限。 */
  readonly maxSyntaxNodes?: number;
  /** 语法树嵌套深度上限。 */
  readonly maxDepth?: number;
}

function isPrimitive(value: unknown): value is WikitextPrimitive {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function extractProps(token: TokenLike): Readonly<Record<string, WikitextPrimitive>> {
  const props: Record<string, WikitextPrimitive> = {};
  for (const key of PROP_KEYS) {
    const value = token[key];
    if (isPrimitive(value)) {
      props[key] = value;
    }
  }
  return props;
}

/**
 * 把上游 token 树转换为本包定义的源码语法树。
 * 普通文本按顺序定位，空节点及带隐含语法间隔的内容使用上游相对位置。
 * @param rootToken 上游解析器返回的根 token。
 * @param source 归一化后的源码。
 * @param limits 构造预算；缺省时使用共享默认值。
 */
export function buildSyntaxTree(
  rootToken: TokenLike,
  source: string,
  limits: BuildSyntaxLimits = {},
): WikitextSyntaxRoot {
  const maxSyntaxNodes = limits.maxSyntaxNodes ?? DEFAULT_MAX_SYNTAX_NODES;
  const maxDepth = limits.maxDepth ?? DEFAULT_MAX_DEPTH;
  const tokenRanges = new WeakMap<TokenLike, WikitextRange>();
  const positions: PositionIndex = createPositionIndex(source);
  let count = 0;

  const build = (
    token: TokenLike,
    start: number,
    text: string,
    path: string,
    depth: number,
  ): WikitextSyntaxNode => {
    count++;
    if (count > maxSyntaxNodes) {
      throw new WikitextParseError(
        "SOURCE_TOO_COMPLEX",
        `Syntax node count exceeds the limit of ${maxSyntaxNodes}.`,
      );
    }
    if (depth > maxDepth) {
      throw new WikitextParseError(
        "SOURCE_TOO_COMPLEX",
        `Syntax nesting depth exceeds the limit of ${maxDepth}.`,
      );
    }

    const range: WikitextRange = [start, start + text.length];
    tokenRanges.set(token, range);
    const position = positions.position(range);

    const children: WikitextSyntaxNode[] = [];
    let cursor = 0;
    let relativeIndicesReady = false;
    const childTokens = token.childNodes ?? [];
    for (const [index, child] of childTokens.entries()) {
      const childPath = `${path}.${index}`;
      const childText = child.toString();
      let childOffset: number;
      if (
        !childText ||
        token.type === "include" ||
        token.type === "ext" ||
        token.type === "image-parameter"
      ) {
        if (!relativeIndicesReady) {
          // 先计算末位兄弟的位置，避免宽节点逐个查询时反复扫描前面的兄弟。
          if (childTokens.length > 1) {
            token.getRelativeIndex(childTokens.length - 1);
          }
          relativeIndicesReady = true;
        }
        childOffset = token.getRelativeIndex(index);
      } else {
        const match = text.indexOf(childText, cursor);
        childOffset = match < 0 ? cursor : match;
      }
      children.push(build(child, start + childOffset, childText, childPath, depth + 1));
      cursor = childOffset + childText.length;
    }

    const rawAttributes = extractAttributes(token);
    const node: WikitextSyntaxNode = {
      id: path,
      type: token.type ?? "text",
      range,
      position,
      props: extractProps(token),
      attributes: toSyntaxAttributes(rawAttributes, tokenRanges, range),
      children,
    };
    return node;
  };

  const root = build(rootToken, 0, source, "0", 0) as WikitextSyntaxRoot;
  return root;
}
