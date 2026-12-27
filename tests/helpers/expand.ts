import { WikitextParseError } from "@/core/errors";
import {
  createTemplateTableProvider,
  createWikitextCompiler,
  type WikitextCompileCallOptions,
  type WikitextCompilerOptions,
  type WikitextTemplateGetter,
  type WikitextTemplateProvider,
  type WikitextTemplateTable,
} from "react-wikitext/expand";
import { createWikiparser, type WikitextParser } from "react-wikitext/parse";

export interface TestCompileOptions
  extends
    WikitextCompileCallOptions,
    Partial<Pick<WikitextCompilerOptions, "parser" | "provider" | "profile">> {
  readonly templates?: WikitextTemplateTable;
}

/** 为单次编译提供固定版本的模板来源。 */
export function templateProvider(get: WikitextTemplateGetter): WikitextTemplateProvider {
  return {
    key: "test",
    open: () => ({ key: "test", revision: "v1", get }),
  };
}

/** 执行单次编译并释放实例，直接返回公共 API 的编译结果。 */
export async function compileWikitext(
  source: string,
  {
    parser = createWikiparser(),
    templates = {},
    provider,
    profile,
    ...options
  }: TestCompileOptions = {},
) {
  const compiler = createWikitextCompiler({
    parser,
    provider: provider ?? createTemplateTableProvider({ key: "test", revision: "v1", templates }),
    ...(profile === undefined ? {} : { profile }),
  });
  try {
    return await compiler.compile({ key: "test", revision: "v1", text: source }, options);
  } finally {
    await compiler.dispose();
  }
}

/** 包装默认 parser，在指定源码的语法编译阶段抛出解析错误。 */
export function parserThrowingOn(marker: string): WikitextParser {
  const base = createWikiparser();
  return {
    ...base,
    name: "marker-parser",
    version: "1.0.0",
    key: "marker-parser@1.0.0",
    compile(source, compileOptions) {
      if (source === marker) {
        throw new WikitextParseError("PARSE_FAILED", "Rejected marker source: " + marker);
      }
      return base.compile(source, compileOptions);
    },
  };
}
