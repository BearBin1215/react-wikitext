import { decodeHTMLStrict } from "entities";
import { WikitextExpandError, type WikitextExpandErrorCode } from "../ast/errors";
import type { WikitextDiagnostic, WikitextSyntaxNode, WikitextSyntaxRoot } from "../ast/model";
import {
  concatOutputs,
  EMPTY_OUTPUT,
  generatedOutput,
  literalOutput,
  outputLength,
  outputText,
  tagInvocation,
  trimOutput,
  type WikitextOutput,
} from "../ast/sourceGraph/output";
import type {
  WikitextInvocationKind,
  WikitextInvocationStatus,
  WikitextSourceId,
  WikitextSourceSpan,
  WikitextTextSource,
} from "../ast/sourceGraph/types";
import { isBlankAscii, trimAscii } from "../shared/whitespace";
import { evaluateExpression } from "./expression";
import {
  codePointLength,
  errorOutput,
  isErrorOutput,
  pad,
  replaceText,
  substring,
  tagOutput,
  titleParts,
  urlDecode,
  urlEncode,
} from "./functions";
import { findChild, isCallNode, isRawExtension, stripComments } from "./syntax";
import { comparisonValue, equalValues, switchBranch } from "./switch";

/** 规范化后的模板程序包含有效正文与语法树。 */
export interface TemplateProgram {
  readonly title: string;
  /** 有效正文文本源（include 过滤后的 LF 文本）。 */
  readonly source: WikitextTextSource;
  readonly syntax: WikitextSyntaxRoot;
}

/** 求值调用记录；装配阶段由 `WikitextInvocation.outputs` 补齐它在展开结果中的出现位置。 */
export interface InvocationDraft {
  id: string;
  kind: WikitextInvocationKind;
  name: string;
  scopeId: string;
  parentId?: string;
  sourceId: WikitextSourceId;
  start: number;
  end: number;
  status: WikitextInvocationStatus;
  templateTitle?: string;
  reason?: string;
}

/** 本轮确定需要的模板；携带实际调用位置供 provider 诊断。 */
interface TemplateDemand {
  readonly location: WikitextSourceSpan;
  readonly callerTitle?: string;
}

/** 求值环境；所有数据由编译器提供。`Evaluator` 的实例字段只属于本次求值，不跨编译共享。 */
interface EvaluateContext {
  readonly pageName: string;
  /** 查找已编译模板程序；未命中时求值器记录需求并推迟本轮。 */
  readonly program: (title: string) => TemplateProgram | undefined;
  /** 查找已确认失败或缺失的模板；返回结果时不重复获取。 */
  readonly failure: (title: string) =>
    | {
        readonly code: WikitextExpandErrorCode;
        readonly message: string;
        readonly cause?: unknown;
      }
    | undefined;
  /** 把动态标题文本规范化为模板标题。 */
  readonly normalizeTitle: (text: string, pageName: string) => string | undefined;
  readonly reportDiagnostic: (diagnostic: WikitextDiagnostic) => void;
  readonly maxDepth: number;
  readonly maxInvocations: number;
  readonly maxLength: number;
  readonly failureMode: "preserve" | "throw";
}

/** 只有实际依赖待获取模板的表达式需要延后求值。 */
const PENDING_OUTPUT: WikitextOutput = { ...EMPTY_OUTPUT, unresolved: "pending" };

/** 调度器按模板需求决定是否重试。最后一轮的 partial 表示仍有保留调用或可见错误。 */
interface Evaluation {
  readonly demands: ReadonlyMap<string, TemplateDemand>;
  readonly output: WikitextOutput;
  readonly invocations: readonly InvocationDraft[];
  readonly partial: boolean;
}

interface Binding {
  readonly key?: string;
  readonly keyNode?: WikitextSyntaxNode;
  readonly valueNode: WikitextSyntaxNode;
  readonly caller: Frame;
  readonly trim: boolean;
}

interface ArgumentSlot {
  readonly node: WikitextSyntaxNode;
  readonly frame: Frame;
  readonly trim: boolean;
  cached?: WikitextOutput;
}

interface ArgumentScope {
  readonly bindings: readonly Binding[];
  readonly slots: Map<string, ArgumentSlot>;
  keys: "unread" | "pending" | "resolved";
}

// MediaWiki 在调用方作用域内复用无参模板的展开结果。这里仅复用原文身份，调用记录仍逐次生成。
class RawScope {
  private children?: Map<string, RawScope>;
  private ids?: Map<WikitextSyntaxNode, symbol>;

  child(title: string): RawScope {
    this.children ??= new Map();
    const scope = this.children.get(title) ?? new RawScope();
    this.children.set(title, scope);
    return scope;
  }

  id(node: WikitextSyntaxNode): symbol {
    this.ids ??= new Map();
    const id = this.ids.get(node) ?? Symbol();
    this.ids.set(node, id);
    return id;
  }
}

interface Frame {
  readonly rawScope: RawScope;
  readonly source: WikitextTextSource;
  readonly title?: string;
  /** 词法模板祖先路径；循环检测只看这条路径。 */
  readonly ancestors: readonly string[];
  readonly scopeId: string;
  /** 当前 frame 的调用方参数绑定；只有模板 frame 提供。 */
  readonly args?: ArgumentScope;
}

interface CallContext {
  readonly depth: number;
  readonly parentInvocationId?: string;
}

/** 参数值内部按非行首处理，保留上游对嵌套模板的隐式换行。 */
const ARGUMENT_PREVIOUS_CHAR = " ";

/** 可在展开阶段求值的纯 wikitext 解析器函数。 */
const MAGIC_WORD_FUNCTIONS: ReadonlySet<string> = new Set([
  "if",
  "ifeq",
  "switch",
  "iferror",
  "expr",
  "ifexpr",
  "len",
  "sub",
  "replace",
  "titleparts",
  "padleft",
  "padright",
  "urlencode",
  "urldecode",
  "lc",
  "uc",
  "lcfirst",
  "ucfirst",
  "trim",
  "tag",
]);

function plainText(output: WikitextOutput, includeRaw = false): string {
  return stripComments(
    output.pieces.map((piece) => (!includeRaw && piece.rawId ? "" : piece.text)),
  );
}

function implicitNewline(text: string, previousChar: string, heading: boolean): boolean {
  if (!text || previousChar === "" || previousChar === "\n") {
    return false;
  }
  const visible = text.replace(/^(?:<!--[\s\S]*?-->)+/u, "");
  const structural = heading ? /^(?:\{\||[:;#*=])/u : /^(?:\{\||[:;#*])/u;
  return structural.test(visible);
}

function stringProp(node: WikitextSyntaxNode, key: string): string | undefined {
  const value = node.props[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * 在不可变 frame 上求值模板与解析器函数。
 *
 * 求值是同步的：需要尚未编译的模板时记录需求并推迟本轮，由调度器统一获取后
 * 重新求值。这样任务顺序、预算分配与输出都不依赖网络返回顺序。
 */
export class Evaluator {
  private readonly demands = new Map<string, TemplateDemand>();
  private readonly invocations: InvocationDraft[] = [];
  private invocationsUsed = 0;
  private produced = 0;
  private partial = false;
  private budgetDiagnosed = false;

  constructor(private readonly context: EvaluateContext) {}

  /** 求值整份文档。 */
  evaluate(source: WikitextSyntaxRoot, textSource: WikitextTextSource): Evaluation {
    const frame: Frame = {
      source: textSource,
      ancestors: [],
      scopeId: "scope:root",
      rawScope: new RawScope(),
    };
    const output = this.evaluateRange(
      frame,
      source.range[0],
      source.range[1],
      source.children,
      { depth: 0 },
      "",
    );
    return {
      output,
      demands: this.demands,
      invocations: this.invocations,
      partial: this.partial,
    };
  }

  private span(frame: Frame, node: WikitextSyntaxNode): WikitextSourceSpan {
    return this.callSpan(frame, node.range[0], node.range[1]);
  }

  private callSpan(frame: Frame, start: number, end: number): WikitextSourceSpan {
    return { sourceId: frame.source.id, start, end };
  }

  private diagnose(
    code: string,
    message: string,
    location: WikitextSourceSpan,
    extra: {
      readonly invocationId: string;
      readonly templateTitle?: string;
    },
  ): void {
    this.context.reportDiagnostic({
      code,
      stage: "expand",
      severity: "warning",
      message,
      location,
      invocationId: extra.invocationId,
      ...(extra.templateTitle === undefined ? {} : { templateTitle: extra.templateTitle }),
    });
  }

  /** 可恢复失败：严格模式抛错，否则记录诊断并保留原文。 */
  private recover(
    code: WikitextExpandErrorCode,
    message: string,
    draft: InvocationDraft,
    frame: Frame,
    node: WikitextSyntaxNode,
    templateTitle?: string,
    cause?: unknown,
  ): WikitextOutput {
    const location = this.span(frame, node);
    if (this.context.failureMode === "throw") {
      throw new WikitextExpandError(code, message, {
        location,
        ...(templateTitle === undefined ? {} : { templateTitle }),
        ...(cause === undefined ? {} : { cause }),
      });
    }
    draft.status = "preserved";
    draft.reason = code;
    this.partial = true;
    this.diagnose(code, message, location, {
      invocationId: draft.id,
      ...(templateTitle === undefined ? {} : { templateTitle }),
    });
    return this.preserve(frame, node);
  }

  /**
   * 预算受限：严格模式抛错，否则保留原文并只在首次记录摘要诊断。
   * 每个调用点仍然各自标记状态，摘要不复制无界的位置列表。
   */
  private budgetFailure(
    diagnosticCode: string,
    message: string,
    draft: InvocationDraft,
    frame: Frame,
    node: WikitextSyntaxNode,
  ): WikitextOutput {
    draft.status = "preserved";
    draft.reason = diagnosticCode;
    this.partial = true;
    if (this.context.failureMode === "throw") {
      throw new WikitextExpandError("EXPANSION_BUDGET_EXCEEDED", message, {
        location: this.span(frame, node),
      });
    }
    if (!this.budgetDiagnosed) {
      this.budgetDiagnosed = true;
      this.diagnose(diagnosticCode, message, this.span(frame, node), {
        invocationId: draft.id,
      });
    }
    return tagInvocation(this.preserve(frame, node), draft.id);
  }

  private preserve(frame: Frame, node: WikitextSyntaxNode): WikitextOutput {
    return {
      ...literalOutput(
        frame.source.text.slice(node.range[0], node.range[1]),
        this.span(frame, node),
      ),
      unresolved: "preserved",
    };
  }

  private evaluateRange(
    frame: Frame,
    start: number,
    end: number,
    children: readonly WikitextSyntaxNode[],
    context: CallContext,
    previousChar: string,
  ): WikitextOutput {
    const parts: WikitextOutput[] = [];
    let cursor = start;
    let previous = previousChar;
    for (const child of children) {
      if (child.range[1] <= start || child.range[0] >= end) {
        continue;
      }
      if (child.range[0] > cursor) {
        parts.push(this.literal(frame, cursor, child.range[0]));
      }
      const output = this.evaluateNode(child, frame, context, previous);
      parts.push(output);
      const last = output.pieces.at(-1);
      if (last && last.text) {
        previous = last.text.slice(-1);
      }
      cursor = Math.max(cursor, child.range[1]);
    }
    if (end > cursor) {
      parts.push(this.literal(frame, cursor, end));
    }
    return concatOutputs(parts);
  }

  private literal(frame: Frame, start: number, end: number): WikitextOutput {
    if (end <= start) {
      return EMPTY_OUTPUT;
    }
    return literalOutput(frame.source.text.slice(start, end), this.callSpan(frame, start, end));
  }

  private evaluateNode(
    node: WikitextSyntaxNode,
    frame: Frame,
    context: CallContext,
    previousChar: string,
  ): WikitextOutput {
    if (isCallNode(node)) {
      return this.evaluateCall(node, frame, context, previousChar);
    }
    if (node.type === "ext" && isRawExtension(stringProp(node, "name") ?? "")) {
      const span = this.span(frame, node);
      return literalOutput(
        frame.source.text.slice(span.start, span.end),
        span,
        frame.rawScope.id(node),
      );
    }
    if (node.type === "comment" || node.children.length === 0) {
      return this.literal(frame, node.range[0], node.range[1]);
    }
    return this.evaluateRange(
      frame,
      node.range[0],
      node.range[1],
      node.children,
      context,
      previousChar,
    );
  }

  private evaluateCall(
    node: WikitextSyntaxNode,
    frame: Frame,
    context: CallContext,
    previousChar: string,
  ): WikitextOutput {
    const kind: WikitextInvocationKind =
      node.type === "template"
        ? "template"
        : node.type === "magic-word"
          ? "parserFunction"
          : "argument";
    const draft: InvocationDraft = {
      id: `call-${this.invocations.length + 1}`,
      kind,
      name: stringProp(node, "name") ?? "",
      scopeId: frame.scopeId,
      ...(context.parentInvocationId === undefined ? {} : { parentId: context.parentInvocationId }),
      sourceId: frame.source.id,
      start: node.range[0],
      end: node.range[1],
      status: "expanded",
    };
    this.invocations.push(draft);

    const depth = context.depth + 1;
    if (depth > this.context.maxDepth) {
      return this.budgetFailure(
        "DEPTH_BUDGET_EXCEEDED",
        `Template expansion depth exceeds the limit of ${this.context.maxDepth}.`,
        draft,
        frame,
        node,
      );
    }
    if (this.invocationsUsed >= this.context.maxInvocations) {
      return this.budgetFailure(
        "INVOCATION_BUDGET_EXCEEDED",
        `Template expansion reached the invocation limit of ${this.context.maxInvocations}.`,
        draft,
        frame,
        node,
      );
    }
    this.invocationsUsed++;

    const inner: CallContext = { depth, parentInvocationId: draft.id };
    const raw =
      node.type === "template"
        ? this.evaluateTemplate(node, frame, draft, inner)
        : node.type === "magic-word"
          ? this.evaluateMagicWord(node, frame, draft, inner)
          : this.evaluateArgument(node, frame, draft, inner, previousChar);

    if (raw.unresolved === "pending") return PENDING_OUTPUT;
    const text = outputText(raw);
    let output = raw;
    if (node.type !== "arg" && implicitNewline(text, previousChar, node.type === "template")) {
      const newline = generatedOutput("\n", this.span(frame, node));
      output = concatOutputs([newline, raw]);
    }
    const length = outputLength(output);
    this.produced += length;
    if (this.produced > this.context.maxLength) {
      // 单次结果超限是可恢复失败：保留调用原文并记录诊断。
      // 整次输出仍然超过硬上限时由编译器统一失败。
      return this.budgetFailure(
        "LENGTH_BUDGET_EXCEEDED",
        `Template expansion exceeds the length limit of ${this.context.maxLength}.`,
        draft,
        frame,
        node,
      );
    }

    const tagged = tagInvocation(output, draft.id);
    return {
      ...tagged,
      marks: [{ invocationId: draft.id, start: 0, end: length }, ...tagged.marks],
    };
  }

  private evaluateTemplate(
    node: WikitextSyntaxNode,
    frame: Frame,
    draft: InvocationDraft,
    context: CallContext,
  ): WikitextOutput {
    const modifier = stringProp(node, "modifier") ?? "";
    if (modifier) {
      return this.recover(
        "UNSUPPORTED_CALL",
        `Transclusion modifier "${modifier}" is not supported.`,
        draft,
        frame,
        node,
      );
    }

    const name = this.resolveTemplateName(node, frame, context);
    if (name === "pending") return PENDING_OUTPUT;
    if (name === "preserved") {
      return this.recover(
        "UNRESOLVED_DEPENDENCY",
        "The template name depends on a call that could not be expanded.",
        draft,
        frame,
        node,
      );
    }
    draft.name = name.title ?? name.text;
    // 配对的花括号可能没有形成可求值的调用，不能把残留标记当作模板标题请求。
    if (!name.title || /[{}]/u.test(name.title)) {
      return this.recover(
        "TEMPLATE_NOT_FOUND",
        `Template "${name.text}" could not be resolved to a valid title.`,
        draft,
        frame,
        node,
      );
    }
    const title = name.title;
    draft.templateTitle = title;
    if (frame.ancestors.includes(title)) {
      return this.recover(
        "TEMPLATE_LOOP",
        `Template loop detected: ${title}.`,
        draft,
        frame,
        node,
        title,
      );
    }

    const program = this.context.program(title);
    if (!program) {
      const failure = this.context.failure(title);
      if (failure) {
        return this.recover(
          failure.code,
          failure.message,
          draft,
          frame,
          node,
          title,
          failure.cause,
        );
      }
      if (!this.demands.has(title)) {
        this.demands.set(title, {
          location: this.span(frame, node),
          ...(frame.title === undefined ? {} : { callerTitle: frame.title }),
        });
      }
      return PENDING_OUTPUT;
    }

    const args: ArgumentScope = {
      bindings: this.buildBindings(node, frame),
      slots: new Map(),
      keys: "unread",
    };
    const templateFrame: Frame = {
      source: program.source,
      title: program.title,
      ancestors: [...frame.ancestors, title],
      scopeId: `scope:${draft.id}`,
      rawScope: args.bindings.length ? new RawScope() : frame.rawScope.child(title),
      args,
    };
    return this.evaluateRange(
      templateFrame,
      program.syntax.range[0],
      program.syntax.range[1],
      program.syntax.children,
      context,
      "",
    );
  }

  private resolveTemplateName(
    node: WikitextSyntaxNode,
    frame: Frame,
    context: CallContext,
  ): { text: string; title?: string } | "pending" | "preserved" {
    const nameNode = findChild(node, "template-name");
    if (!nameNode) {
      return { text: "" };
    }
    const dynamic = nameNode.children.some(isCallNode);
    if (!dynamic) {
      const text = stripComments(
        frame.source.text.slice(nameNode.range[0], nameNode.range[1]),
      ).trim();
      const parsed = stringProp(node, "name");
      const title = parsed === undefined ? text : parsed;
      return { text, ...(title ? { title } : {}) };
    }
    const evaluated = this.evaluateRange(
      frame,
      nameNode.range[0],
      nameNode.range[1],
      nameNode.children,
      context,
      "",
    );
    if (evaluated.unresolved) return evaluated.unresolved;
    const text = plainText(evaluated, true).trim();
    if (!text) {
      return { text };
    }
    const title = this.context.normalizeTitle(text, frame.title ?? this.context.pageName);
    return { text, ...(title ? { title } : {}) };
  }

  private buildBindings(node: WikitextSyntaxNode, caller: Frame): Binding[] {
    const bindings: Binding[] = [];
    let anonymous = 0;
    for (const parameter of node.children) {
      if (parameter.type !== "parameter") {
        continue;
      }
      const anonymousParam = parameter.props.anon === true;
      let key: string | undefined;
      let keyNode: WikitextSyntaxNode | undefined;
      if (anonymousParam) {
        anonymous++;
        key = stringProp(parameter, "name") ?? String(anonymous);
      } else {
        keyNode = findChild(parameter, "parameter-key");
        if (!keyNode || !keyNode.children.some(isCallNode)) {
          key =
            stringProp(parameter, "name") ??
            (keyNode
              ? trimAscii(
                  stripComments(caller.source.text.slice(keyNode.range[0], keyNode.range[1])),
                )
              : "");
          keyNode = undefined;
        }
      }
      const valueNode = findChild(parameter, "parameter-value");
      if (!valueNode) {
        continue;
      }
      bindings.push({
        ...(key === undefined ? {} : { key }),
        ...(keyNode === undefined ? {} : { keyNode }),
        valueNode,
        caller,
        trim: !anonymousParam,
      });
    }
    return bindings;
  }

  /** 参数名在首次读取时才求值，未使用的模板参数不触发解析。 */
  private resolveArgument(
    frame: Frame,
    name: string,
    draft: InvocationDraft,
    context: CallContext,
  ): ArgumentSlot | "pending" | undefined {
    const args = frame.args;
    if (!args) {
      return undefined;
    }
    if (args.keys === "unread") {
      args.keys = "resolved";
      for (const binding of args.bindings) {
        let key = binding.key;
        if (binding.keyNode) {
          const evaluated = this.evaluateRange(
            binding.caller,
            binding.keyNode.range[0],
            binding.keyNode.range[1],
            binding.keyNode.children,
            context,
            "",
          );
          if (evaluated.unresolved === "pending") {
            // 键名可能覆盖任何已绑定的参数，不能提前读取旧值或默认值。
            args.keys = "pending";
            continue;
          }
          if (evaluated.unresolved) {
            this.diagnose(
              "UNRESOLVED_DEPENDENCY",
              "A template parameter name depends on a call that could not be expanded.",
              this.span(binding.caller, binding.keyNode),
              { invocationId: draft.id },
            );
            this.partial = true;
            continue;
          }
          key = trimAscii(plainText(evaluated, true));
        }
        if (key !== undefined) {
          // 与站点一致：后出现的同名参数覆盖先前的，包括具名覆盖匿名。
          args.slots.set(key, {
            node: binding.valueNode,
            frame: binding.caller,
            trim: binding.trim,
          });
        }
      }
    }
    return args.keys === "pending" ? "pending" : args.slots.get(name);
  }

  private evaluateArgument(
    node: WikitextSyntaxNode,
    frame: Frame,
    draft: InvocationDraft,
    context: CallContext,
    previousChar: string,
  ): WikitextOutput {
    const nameNode = findChild(node, "arg-name");
    let name = "";
    if (nameNode) {
      if (nameNode.children.some(isCallNode)) {
        const evaluated = this.evaluateRange(
          frame,
          nameNode.range[0],
          nameNode.range[1],
          nameNode.children,
          context,
          "",
        );
        if (evaluated.unresolved === "pending") return PENDING_OUTPUT;
        if (evaluated.unresolved) {
          return this.recover(
            "UNRESOLVED_DEPENDENCY",
            "The argument name depends on a call that could not be expanded.",
            draft,
            frame,
            node,
          );
        }
        name = trimAscii(plainText(evaluated, true));
      } else {
        name = trimAscii(
          stripComments(frame.source.text.slice(nameNode.range[0], nameNode.range[1])),
        );
      }
    }
    draft.name = name;

    const slot = this.resolveArgument(frame, name, draft, context);
    if (slot === "pending") return PENDING_OUTPUT;
    if (slot) {
      slot.cached ??= this.evaluateNode(slot.node, slot.frame, context, ARGUMENT_PREVIOUS_CHAR);
      return slot.trim ? trimOutput(slot.cached) : slot.cached;
    }

    const defaultNode = findChild(node, "arg-default");
    if (defaultNode) {
      return this.evaluateRange(
        frame,
        defaultNode.range[0],
        defaultNode.range[1],
        defaultNode.children,
        context,
        previousChar,
      );
    }
    // 既没有实参也没有默认值：原文保留，整次编译标记为 partial。
    draft.status = "preserved";
    draft.reason = "UNRESOLVED_DEPENDENCY";
    this.partial = true;
    return this.preserve(frame, node);
  }

  private evaluateMagicWord(
    node: WikitextSyntaxNode,
    frame: Frame,
    draft: InvocationDraft,
    context: CallContext,
  ): WikitextOutput {
    const name = (stringProp(node, "name") ?? "").toLowerCase();
    const modifier = stringProp(node, "modifier") ?? "";
    draft.name = name;
    if (modifier) {
      return this.recover(
        "UNSUPPORTED_CALL",
        `Magic word modifier "${modifier}" is not supported.`,
        draft,
        frame,
        node,
      );
    }
    if (name === "!") {
      return generatedOutput("|", this.span(frame, node));
    }
    if (name === "=") {
      return generatedOutput("=", this.span(frame, node));
    }
    if (!MAGIC_WORD_FUNCTIONS.has(name)) {
      return this.recover(
        "UNSUPPORTED_CALL",
        `Parser function "${name || "unknown"}" is not supported.`,
        draft,
        frame,
        node,
      );
    }

    const anchor = this.span(frame, node);
    const params = node.children.filter((child) => child.type === "parameter");
    const values = new Map<WikitextSyntaxNode, WikitextOutput>();
    let pending = false;
    const read = (param: WikitextSyntaxNode | undefined): WikitextOutput => {
      if (!param) {
        return EMPTY_OUTPUT;
      }
      const cached = values.get(param);
      if (cached) {
        return cached;
      }
      const output = this.evaluateNode(param, frame, context, "");
      pending ||= output.unresolved === "pending";
      values.set(param, output);
      return output;
    };
    const readValue = (param: WikitextSyntaxNode | undefined): WikitextOutput =>
      trimOutput(read(param));
    const readComparison = (param: WikitextSyntaxNode | undefined) => {
      const output = read(param);
      return output.unresolved ? undefined : comparisonValue(output);
    };
    const readArg = (index: number): string | undefined => {
      const output = read(params[index]);
      return output.unresolved ? undefined : trimAscii(plainText(output));
    };
    const readNumberArg = (index: number): number | undefined => {
      const text = readArg(index);
      if (text === undefined) {
        return undefined;
      }
      const value = Number.parseInt(text, 10);
      return Number.isFinite(value) ? value : 0;
    };
    const dependency = (): WikitextOutput =>
      pending
        ? PENDING_OUTPUT
        : this.recover(
            "UNRESOLVED_DEPENDENCY",
            "The parser function depends on a call that could not be expanded.",
            draft,
            frame,
            node,
          );
    const result = (text: string): WikitextOutput => generatedOutput(text, anchor);

    if (name === "if") {
      if (params.length <= 1) {
        return EMPTY_OUTPUT;
      }
      const condition = read(params[0]);
      if (condition.unresolved) {
        return dependency();
      }
      const nonempty =
        condition.pieces.some((piece) => piece.rawId) || !isBlankAscii(plainText(condition));
      return readValue(nonempty ? params[1] : params[2]);
    }

    if (name === "ifeq") {
      if (params.length < 3) {
        return EMPTY_OUTPUT;
      }
      const left = readComparison(params[0]);
      if (left === undefined) {
        return dependency();
      }
      const right = readComparison(params[1]);
      if (right === undefined) {
        return dependency();
      }
      const branch = equalValues(left, right) ? params[2] : params[3];
      return readValue(branch);
    }

    if (name === "iferror") {
      const condition = readValue(params[0]);
      if (condition.unresolved) {
        return dependency();
      }
      if (isErrorOutput(decodeHTMLStrict(plainText(condition)))) {
        return readValue(params[1]);
      }
      if (params.length >= 3) {
        return readValue(params[2]);
      }
      return condition;
    }

    if (name === "expr" || name === "ifexpr") {
      const expression = read(params[0]);
      if (expression.unresolved) return dependency();
      const text = trimAscii(plainText(expression, true));
      const value = evaluateExpression(decodeHTMLStrict(text));
      if (value === undefined) {
        this.partial = true;
        this.diagnose("EXPRESSION_ERROR", `Expression could not be evaluated: ${text}`, anchor, {
          invocationId: draft.id,
        });
        return result(errorOutput(`Expression error: ${text}`));
      }
      if (name === "expr") return result(value);
      const branch = Number(value) !== 0 ? params[1] : params[2];
      return readValue(branch);
    }

    if (name === "len") {
      const text = readArg(0);
      if (text === undefined) {
        return dependency();
      }
      return result(String(codePointLength(text)));
    }

    if (name === "sub") {
      const text = readArg(0);
      if (text === undefined) {
        return dependency();
      }
      const start = readNumberArg(1);
      if (start === undefined) {
        return dependency();
      }
      const lengthText = readArg(2);
      if (lengthText === undefined) {
        return dependency();
      }
      const length = lengthText ? Number.parseInt(lengthText, 10) : undefined;
      return result(
        substring(
          text,
          start,
          length !== undefined && Number.isFinite(length) ? length : undefined,
        ),
      );
    }

    if (name === "replace") {
      const text = readArg(0);
      const from = readArg(1);
      const to = readArg(2);
      if (text === undefined || from === undefined || to === undefined) {
        return dependency();
      }
      const limitText = readArg(3);
      if (limitText === undefined) return dependency();
      const limit = limitText ? Number.parseInt(limitText, 10) : -1;
      return result(replaceText(text, from, to, Number.isFinite(limit) ? limit : -1));
    }

    if (name === "titleparts") {
      const text = readArg(0);
      if (text === undefined) {
        return dependency();
      }
      const count = readNumberArg(1);
      const first = readNumberArg(2);
      if (count === undefined || first === undefined) return dependency();
      return result(titleParts(text, count, first));
    }

    if (name === "padleft" || name === "padright") {
      const text = readArg(0);
      if (text === undefined) {
        return dependency();
      }
      const length = readNumberArg(1);
      const padding = readArg(2);
      if (length === undefined || padding === undefined) return dependency();
      return result(pad(text, length, padding, name === "padleft" ? "left" : "right"));
    }

    if (name === "urlencode" || name === "urldecode") {
      const text = readArg(0);
      if (text === undefined) {
        return dependency();
      }
      return result(name === "urlencode" ? urlEncode(text) : urlDecode(text));
    }

    if (
      name === "lc" ||
      name === "uc" ||
      name === "lcfirst" ||
      name === "ucfirst" ||
      name === "trim"
    ) {
      const text = readArg(0);
      if (text === undefined) {
        return dependency();
      }
      const characters = Array.from(text);
      const first = characters[0] ?? "";
      const rest = characters.slice(1).join("");
      const value =
        name === "lc"
          ? text.toLowerCase()
          : name === "uc"
            ? text.toUpperCase()
            : name === "lcfirst"
              ? first.toLowerCase() + rest
              : name === "ucfirst"
                ? first.toUpperCase() + rest
                : text.trim();
      return result(value);
    }

    if (name === "tag") {
      const tagName = readArg(0);
      if (tagName === undefined) {
        return dependency();
      }
      const content = readValue(params[1]);
      if (content.unresolved) {
        return dependency();
      }
      const attributes: Array<{ name: string; value: string }> = [];
      for (const param of params.slice(2)) {
        const key = stringProp(param, "name");
        if (!key) {
          continue;
        }
        const value = readValue(findChild(param, "parameter-value"));
        if (value.unresolved) {
          return dependency();
        }
        attributes.push({ name: key, value: outputText(value) });
      }
      const output = tagOutput(tagName, outputText(content), attributes);
      if (output === undefined) {
        return this.recover(
          "UNSUPPORTED_CALL",
          `#tag received an invalid tag name: ${tagName}`,
          draft,
          frame,
          node,
        );
      }
      return generatedOutput(
        output,
        anchor,
        isRawExtension(tagName) ? frame.rawScope.id(node) : undefined,
      );
    }

    return switchBranch(params, readComparison, readValue, dependency);
  }
}
