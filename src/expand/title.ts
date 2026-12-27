import type { ResolvedParseLimits } from "../core/limits";
import type { WikitextParser } from "../parser/types";
import type { WikitextLruCache } from "./cache";
import { limitsKey } from "./options";
import { compileSyntax, isFatalParserError } from "./syntax";

/** 用解析器规范化动态标题，缓存有效标题和无法解析的结果。 */
export function createTitleResolver(
  parser: WikitextParser,
  cache: WikitextLruCache<string | null>,
): (text: string, pageName: string, limits: ResolvedParseLimits) => string | undefined {
  return (text, pageName, limits) => {
    // 先校验实际标题，再为解析器补上不计入标题长度的合成定界符。
    if (text.length > limits.maxSourceLength) {
      return undefined;
    }
    const key = JSON.stringify([limitsKey(limits), pageName, text]);
    const cached = cache.get(key);
    if (cached !== undefined) {
      return cached ?? undefined;
    }
    let title: string | null = null;
    const snippet = `{{${text}}}`;
    try {
      const program = compileSyntax(
        parser,
        snippet,
        {
          ...limits,
          maxSourceLength: Math.max(limits.maxSourceLength, snippet.length),
        },
        { pageName },
      );
      // 名称展开出的竖线、修饰符或闭合符不能改变原调用的范围或实参。
      const [template] = program.syntax.children;
      const field = template?.children[0];
      if (
        program.syntax.children.length === 1 &&
        template?.type === "template" &&
        field?.type === "template-name" &&
        field.range[0] === 2 &&
        field.range[1] === program.source.length - 2 &&
        typeof template.props.name === "string" &&
        template.props.name
      ) {
        title = template.props.name;
      }
    } catch (error) {
      if (isFatalParserError(error)) throw error;
    }
    cache.set(key, title);
    return title ?? undefined;
  };
}
