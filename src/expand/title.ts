import type { ResolvedParseLimits } from "../ast/limits";
import type { WikitextParser } from "../parse/types";
import type { WikitextLruCache } from "./cache";
import { limitsKey, syntaxLimits } from "./options";

/**
 * 创建模板标题规范化函数。
 *
 * 规范化交给 parser：把文本包成 `{{...}}` 编译一次，读取模板名。结果按
 * 解析预算、页面名与文本缓存。编译失败按“无法解析”缓存，避免重复尝试。
 * @param parser 宿主注入的解析器。
 * @param cache 标题缓存。
 */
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
      const program = parser.compile(snippet, {
        pageName,
        ...syntaxLimits(limits),
        maxSourceLength: Math.max(limits.maxSourceLength, snippet.length),
      });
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
    } catch {
      title = null;
    }
    cache.set(key, title);
    return title ?? undefined;
  };
}
