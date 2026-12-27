import type { ResolvedParseLimits } from "../core/limits";
import type { SyntaxRootRecord } from "./model";

/** 预处理只消费已归一化的区间，产物不能交给语义构建器。 */
export interface Preprocessor {
  readonly compile: (...args: never[]) => unknown;
  scanCalls(source: string, pageName: string, limits: ResolvedParseLimits): SyntaxRootRecord;
  normalizeTitle(value: string): string | undefined;
}

// 站点规则随选项解析函数传递，兼容跨 ESM 和 CJS 的包装器。调用扫描另校验 compile 的身份。
export const PREPROCESSOR = Symbol.for("react-wikitext.preprocessor/1");

export function getPreprocessor(parser: { resolveOptions: unknown }): Preprocessor | undefined {
  return (parser.resolveOptions as { [PREPROCESSOR]?: Preprocessor })[PREPROCESSOR];
}
