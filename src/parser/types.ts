import type { ResolvedParseLimits } from "../core/limits";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { WikitextParsedSnapshot } from "../snapshots/parsed";
import type { WikitextRoot } from "../ast/model";
import type { WikitextSyntaxRoot } from "../syntax/model";

/** 生效的解析选项；合并创建时默认值与单次选项后的结果。 */
export interface WikitextResolvedParseOptions extends ResolvedParseLimits {
  /** 生效的页面名。 */
  readonly pageName?: string;
  /** 是否把源码语法树放进公共快照。 */
  readonly retainSyntax: boolean;
}

/** 解析选项，可以在创建 parser 或单次解析时提供。 */
export interface WikitextParseOptions {
  /** 页面名，供解析器解析相对链接和上下文相关语法。 */
  readonly pageName?: string;
  /** 归一化后的源码上限，默认 100_000 字符。 */
  readonly maxSourceLength?: number;
  /** 源码语法树的节点数上限，默认 50_000。 */
  readonly maxSyntaxNodes?: number;
  /** 语义树的节点数上限，默认 50_000。 */
  readonly maxSemanticNodes?: number;
  /** 树的嵌套深度上限，默认 1_000。 */
  readonly maxDepth?: number;
  /**
   * 是否把源码语法树放进公共快照，默认关闭。
   *
   * 它只影响调试用语法树是否公开：源码文本、语义节点的 `origin` 始终存在，
   * 查询函数也不读取语法树。
   */
  readonly retainSyntax?: boolean;
}

/** 语义构建选项；`diagnostics` 由调用方提供可写数组以便收集归一化诊断。 */
export interface WikitextBuildOptions extends WikitextParseOptions {
  /** 归一化阶段诊断的接收数组；省略时丢弃。 */
  readonly diagnostics?: WikitextDiagnostic[];
}

/** 传给适配器的有效构造预算；只包含构造源码语法树需要的上限。 */
export interface WikitextParserLimits {
  /** 源码语法树的节点数上限。 */
  readonly maxSyntaxNodes: number;
  /** 语法树的嵌套深度上限。 */
  readonly maxDepth: number;
}

/** 传给适配器的解析上下文。 */
export interface WikitextParserContext {
  /** 归一化后的源码。 */
  readonly source: string;
  /** 页面名。 */
  readonly pageName?: string;
  /** 本次解析的有效构造预算；适配器可以据此提前停止构造。 */
  readonly limits?: WikitextParserLimits;
}

/**
 * 解析器适配器：只负责把源码转换成本包定义的源码语法树。
 * 配置、页面上下文等选项由具体适配器处理。
 */
export interface WikitextParserAdapter {
  /** 适配器名称，会写入快照元数据。 */
  readonly name: string;
  /** 解析器版本。 */
  readonly version: string;
  /** 站点已启用的扩展标签名。展开器用它区分原文与可展开的正文。 */
  readonly extensionTags?: readonly string[];
  /**
   * 把源码转换为本包定义的源码语法树。
   * @param source 归一化后的源码。
   * @param context 解析上下文。
   */
  parse(source: string, context: WikitextParserContext): WikitextSyntaxRoot;
}

/** 编译选项：只影响源码语法编译，不构建语义树。 */
export interface WikitextCompileOptions {
  readonly pageName?: string;
  readonly maxSourceLength?: number;
  readonly maxSyntaxNodes?: number;
  readonly maxDepth?: number;
  /** 语义 origin 使用的文本源身份；缺省时使用归一化源身份。 */
  readonly sourceId?: string;
  /** 逻辑键；只有缺省 sourceId 时用于生成身份。 */
  readonly key?: string;
  /** 内容版本；只有缺省 sourceId 时用于生成身份。 */
  readonly revision?: string;
}

/** 一次源码语法编译的产物；同一程序可以多次构建语义树。 */
export interface WikitextSyntaxProgram {
  /** LF 归一化后的源码。 */
  readonly source: string;
  readonly syntax: WikitextSyntaxRoot;
  /** 语义 origin 应引用的文本源。 */
  readonly sourceId: string;
  /** 生效的解析预算；缓存键与重新校验都读取它。 */
  readonly limits: ResolvedParseLimits;
}

/**
 * 解析器实例：源码语法编译与语义构建分开提供，`parse` 是一次性便利入口。
 *
 * 分离的原因：模板只需要调用结构，最终展开文本才需要完整语义树；
 * 缓存也按语法程序失效，避免每次展开重复解析。
 */
export interface WikitextParser {
  /** 解析器名称。 */
  readonly name: string;
  /** 解析器版本。 */
  readonly version: string;
  /** 稳定的解析器身份；缓存键必须包含它。 */
  readonly key: string;
  /** 解析器启用的扩展标签名。省略时展开器按内置的兼容列表保护原文。 */
  readonly extensionTags?: readonly string[];
  /**
   * 计算本次解析实际生效的选项；不会解析源码。
   * @param options 本次解析的选项，未提供的字段使用创建时的默认值。
   */
  resolveOptions(options?: WikitextParseOptions): WikitextResolvedParseOptions;
  /**
   * 只编译源码语法树，不构建语义树。
   * @param source 待编译的源码，编译前会统一换行符并检查长度。
   * @param options 本次编译的选项。
   */
  compile(source: string, options?: WikitextCompileOptions): WikitextSyntaxProgram;
  /**
   * 在已编译的语法树上构建语义树。
   * @param program 语法程序。
   * @param options 本次构建的选项；预算变化会重新检查。
   */
  build(program: WikitextSyntaxProgram, options?: WikitextBuildOptions): WikitextRoot;
  /**
   * 一次性解析：编译语法并构建语义树，返回带最小来源图的快照。
   * @param source 待解析的源码。
   * @param options 本次解析的选项。
   */
  parse(source: string, options?: WikitextParseOptions): WikitextParsedSnapshot;
}

/** 创建解析器时的选项。 */
export interface CreateParserOptions {
  /** 每次解析都会先套用的默认选项。 */
  readonly defaults?: WikitextParseOptions;
  /** 稳定的解析器身份。缺省时由适配器名称、版本以及显式声明的扩展标签列表确定。 */
  readonly key?: string;
}
