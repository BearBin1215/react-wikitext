import { extensionMode, protectsExpansion } from "../lexical/tags";
import { isStringArray } from "../core/guards";
import { WikitextExpandError } from "../core/errors";
import type { ResolvedParseLimits } from "../core/limits";
import { getPreprocessor } from "../syntax/preprocess";
import type { SyntaxRecord, SyntaxRootRecord } from "../syntax/model";
import type {
  WikitextCompileOptions,
  WikitextParser,
  WikitextSyntaxProgram,
} from "../parser/types";

/** 最终正文和没有预处理器的适配器要求完整语法程序。 */
export function compileSyntax(
  parser: WikitextParser,
  source: string,
  { maxSourceLength, maxSyntaxNodes, maxDepth }: ResolvedParseLimits,
  context: Pick<WikitextCompileOptions, "pageName" | "sourceId">,
): WikitextSyntaxProgram {
  const program = parser.compile(source, { ...context, maxSourceLength, maxSyntaxNodes, maxDepth });
  const syntax = program?.syntax;
  if (
    syntax?.type !== "root" ||
    !Array.isArray(syntax.children) ||
    !Array.isArray(syntax.attributes)
  ) {
    throw new WikitextExpandError(
      "INCOMPATIBLE_PARSER",
      "The parser must return a syntax tree for template expansion.",
    );
  }
  return program;
}

/** 保留自定义解析器的完整程序，最终正文解析失败时可以直接用于回退。 */
export interface CallProgram {
  readonly syntax: SyntaxRootRecord;
  readonly full?: WikitextSyntaxProgram;
}

export function compileCalls(
  parser: WikitextParser,
  source: string,
  limits: ResolvedParseLimits,
  context: { pageName: string; sourceId?: string },
): CallProgram {
  const preprocessor = getPreprocessor(parser);
  if (preprocessor?.compile === parser.compile)
    return { syntax: preprocessor.scanCalls(source, context.pageName, limits) };
  const full = compileSyntax(parser, source, limits, context);
  return { syntax: full.syntax, full };
}

/** 编译器自身的失败不能按局部语法错误恢复。 */
export function isFatalParserError(error: unknown): boolean {
  return (
    error instanceof WikitextExpandError &&
    (error.code === "INCOMPATIBLE_PARSER" ||
      error.code === "SOURCE_GRAPH_TOO_LARGE" ||
      error.code === "ABORTED" ||
      error.code === "DISPOSED")
  );
}

/** 未声明站点词表的适配器沿用固定的原文保护范围。 */
const FALLBACK_EXTENSIONS: ReadonlySet<string> = new Set([
  "nowiki",
  "pre",
  "math",
  "syntaxhighlight",
  "source",
  "gallery",
  "imagemagick",
  "imagemap",
  "templatedata",
  "templatestyles",
  "chem",
  "score",
  "timeline",
  "mapframe",
  "graph",
  "ref",
  "references",
  "poem",
  "indicator",
]);

export function expansionExtensions(parser: WikitextParser): ReadonlySet<string> {
  const { extensionTags } = parser;
  if (extensionTags === undefined) return FALLBACK_EXTENSIONS;
  if (!isStringArray(extensionTags)) {
    throw new WikitextExpandError(
      "INCOMPATIBLE_PARSER",
      "extensionTags must be an array of tag names.",
    );
  }
  return new Set(extensionTags.map((name) => name.toLowerCase()));
}

export function findChild(node: SyntaxRecord, type: string): SyntaxRecord | undefined {
  return node.children.find((child) => child.type === type);
}

function isCallNode(node: SyntaxRecord): boolean {
  return node.type === "template" || node.type === "magic-word" || node.type === "arg";
}

export function isRawExtension(extensions: ReadonlySet<string>, name: string): boolean {
  const key = name.toLowerCase();
  return extensions.has(key) && protectsExpansion(extensionMode(key));
}

/**
 * 按源码顺序迭代当前作用域的调用与受保护标签，其余内容直接从原文复制。
 * 普通标记的嵌套深度不能跨模板累加到 JavaScript 调用栈。调用的子树由求值器按需读取。
 */
export function* evaluationNodes(
  extensions: ReadonlySet<string>,
  node: SyntaxRecord,
): IterableIterator<SyntaxRecord> {
  const stack = [{ children: node.children, index: 0 }];
  while (stack.length) {
    const current = stack.at(-1)!;
    const child = current.children[current.index++];
    if (!child) {
      stack.pop();
    } else if (
      isCallNode(child) ||
      (child.type === "ext" &&
        typeof child.props.name === "string" &&
        isRawExtension(extensions, child.props.name))
    ) {
      yield child;
    } else if (child.type !== "comment" && child.children.length) {
      stack.push({ children: child.children, index: 0 });
    }
  }
}

export function needsEvaluation(extensions: ReadonlySet<string>, node: SyntaxRecord): boolean {
  return node.children.length > 0 && !evaluationNodes(extensions, node).next().done;
}
