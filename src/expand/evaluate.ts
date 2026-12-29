import { decodeHTMLStrict } from "entities";
import { WikitextExpandError, type WikitextExpandErrorCode } from "../core/errors";
import type { WikitextDiagnostic } from "../core/diagnostic";
import type { SyntaxRecord, SyntaxRootRecord } from "../syntax/model";
import type { Preprocessor } from "../syntax/preprocess";
import { sourceGraphOverflow } from "../core/source/graph";
import {
  OutputBuffer,
  EMPTY_OUTPUT,
  generatedOutput,
  literalOutput,
  outputText,
  tagInvocation,
  trimOutput,
  type WikitextOutput,
} from "../core/source/output";
import type {
  WikitextInvocationKind,
  WikitextInvocationStatus,
  WikitextSourceId,
  WikitextSourceSpan,
  WikitextTextSource,
} from "../core/source/types";
import { TAG_NAME } from "../lexical/tags";
import { stripComments } from "../lexical/comments";
import { trimParameterName } from "../lexical/template";
import { ArgumentKeys, type ArgumentKey } from "./argumentKey";
import { isBlankAscii, trimAscii } from "../core/whitespace";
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
import { evaluationNodes, findChild, needsEvaluation, isRawExtension } from "./syntax";
import { advance, type Task } from "./task";
import { comparisonValue, equalValues, switchBranch } from "./switch";

/** 嵌入过滤后的正文与预处理调用结构。 */
export interface TemplateProgram {
  /** 有效正文文本源（include 过滤后的 LF 文本）。 */
  readonly source: WikitextTextSource;
  readonly syntax: SyntaxRootRecord;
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
  readonly extensions: ReadonlySet<string>;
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
  readonly siteTitle: Preprocessor["normalizeTitle"] | undefined;
  readonly scannedCalls: boolean;
  readonly reportDiagnostic: (diagnostic: WikitextDiagnostic) => void;
  readonly maxDepth: number;
  readonly maxInvocations: number;
  readonly maxInvocationRecords: number;
  readonly maxSegments: number;
  readonly maxLength: number;
  readonly failureMode: "preserve" | "throw";
}

/** 只有实际依赖待获取模板的表达式需要延后求值。 */
const PENDING_OUTPUT: WikitextOutput = { ...EMPTY_OUTPUT, unresolved: "pending" };

/** 需求清空时，输出、调用与诊断均已按源码顺序提交。 */
interface Evaluation {
  readonly demands: ReadonlyMap<string, TemplateDemand>;
  readonly output: WikitextOutput;
  readonly invocations: readonly InvocationDraft[];
  readonly partial: boolean;
}

/** 探测未超限时，调用数与新增记录数相等。 */
interface ProbeCost {
  calls: number;
  length: number;
}

interface Binding {
  readonly key?: string;
  readonly keyNode?: SyntaxRecord;
  readonly valueNode: SyntaxRecord;
  readonly caller: Frame;
  readonly trim: boolean;
}

interface ArgumentSlot {
  readonly node: SyntaxRecord;
  readonly frame: Frame;
  readonly trim: boolean;
  cached?: WikitextOutput;
}

interface ArgumentScope {
  readonly bindings: readonly Binding[];
  readonly slots: Map<ArgumentKey, ArgumentSlot>;
  readonly names: ArgumentKeys;
  keys: "unread" | "pending" | "resolved";
}

// MediaWiki 在调用方作用域内复用无参模板的展开结果。这里仅复用原文身份，调用记录仍逐次生成。
class RawScope {
  private children?: Map<string, RawScope>;
  private ids?: Map<SyntaxRecord, symbol>;

  child(title: string): RawScope {
    this.children ??= new Map();
    const scope = this.children.get(title) ?? new RawScope();
    this.children.set(title, scope);
    return scope;
  }

  id(node: SyntaxRecord): symbol {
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
  /** 仅带实参的模板需要绑定与值缓存。 */
  readonly args?: ArgumentScope;
}

interface CallContext {
  readonly depth: number;
  readonly parentInvocationId?: string;
}

/** 参数值内部按非行首处理，保留 MediaWiki 对嵌套模板的隐式换行。 */
const ARGUMENT_PREVIOUS_CHAR = " ";
const TAG_ATTRIBUTE = /^[A-Za-z][A-Za-z0-9-]*$/u;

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

function implicitNewline(output: WikitextOutput, previousChar: string, heading: boolean): boolean {
  if (!output.length || previousChar === "" || previousChar === "\n") return false;
  // 注释边界和表格起始符都可能跨片段。只读完整的前导注释和至多两个可见字符。
  let piece = 0;
  let offset = 0;
  function next(): string | undefined {
    const text = output.pieces[piece]?.text;
    if (!text) return undefined;
    const char = text[offset++];
    if (offset === text.length) {
      piece++;
      offset = 0;
    }
    return char;
  }
  let first = next();
  while (first === "<") {
    if (next() !== "!" || next() !== "-" || next() !== "-") return false;
    let hyphens = 0;
    for (;;) {
      const char = next();
      if (!char) return false;
      if (char === ">" && hyphens >= 2) break;
      hyphens = char === "-" ? hyphens + 1 : 0;
    }
    first = next();
  }
  if (first === "{") return next() === "|";
  return first !== undefined && (":;#*".includes(first) || (heading && first === "="));
}

function stringProp(node: SyntaxRecord, key: string): string | undefined {
  const value = node.props[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * 按源码顺序提交调用。等待模板时停在缺失的调用点，用后续独立调用补齐本批请求。
 * 探测产生的调用编号、预算和参数缓存不能提交，前面的模板仍可能消耗任意额度。
 */
export class Evaluator {
  private readonly demands = new Map<string, TemplateDemand>();
  private readonly invocations: InvocationDraft[] = [];
  private readonly stack: Task<WikitextOutput>[] = [];
  private readonly lookahead: ((() => void) | undefined)[] = [];
  private probe?: { count: number; undo: (() => void)[] };
  private invocationsUsed = 0;
  private remainingLength: number;
  private partial = false;
  private budgetDiagnosed = false;

  constructor(private readonly context: EvaluateContext) {
    this.remainingLength = context.maxLength;
  }

  /** 每次调用推进到下一批需求或最终输出。 */
  evaluate(source: SyntaxRootRecord, textSource: WikitextTextSource): Evaluation {
    this.demands.clear();
    if (!this.stack.length)
      this.stack.push(
        this.evaluateContent(
          source,
          {
            source: textSource,
            ancestors: [],
            scopeId: "scope:root",
            rawScope: new RawScope(),
          },
          { depth: 0 },
          "",
        ),
      );
    const output = advance(this.stack);
    if (!output && this.lookahead.length) {
      const { invocationsUsed, remainingLength, partial } = this;
      this.probe = { count: this.invocations.length, undo: [] };
      // 由内向外，每个暂停的调用或字段只探测一次后续内容。已探测的位置也阻止重复检查外层。
      try {
        for (let i = this.lookahead.length - 1; i >= 0; i--) {
          const check = this.lookahead[i];
          if (!check || this.probeExhausted()) break;
          this.lookahead[i] = undefined;
          check();
        }
      } catch (error) {
        // 前面的调用可能消耗额度或缓存实参。只有按顺序求值时才知道最终的分支、深度和记录数。
        if (
          !(error instanceof WikitextExpandError) ||
          (error.code !== "SOURCE_GRAPH_TOO_LARGE" && error.code !== "EXPANSION_BUDGET_EXCEEDED")
        )
          throw error;
      }
      for (const reset of this.probe.undo) reset();
      this.invocationsUsed = invocationsUsed;
      this.remainingLength = remainingLength;
      this.partial = partial;
      this.probe = undefined;
    }
    return {
      output: output ?? PENDING_OUTPUT,
      demands: this.demands,
      invocations: this.invocations,
      partial: this.partial,
    };
  }

  private span(frame: Frame, node: SyntaxRecord): WikitextSourceSpan {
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
    if (this.probe) return;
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
    node: SyntaxRecord,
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
    node: SyntaxRecord,
  ): WikitextOutput {
    if (this.probe || this.context.failureMode === "throw") {
      throw new WikitextExpandError("EXPANSION_BUDGET_EXCEEDED", message, {
        location: this.span(frame, node),
      });
    }
    draft.status = "preserved";
    draft.reason = diagnosticCode;
    this.partial = true;
    if (!this.budgetDiagnosed) {
      this.budgetDiagnosed = true;
      this.diagnose(diagnosticCode, message, this.span(frame, node), {
        invocationId: draft.id,
      });
    }
    return tagInvocation(this.preserve(frame, node), draft.id, this.context.maxSegments);
  }

  private preserve(frame: Frame, node: SyntaxRecord): WikitextOutput {
    return {
      ...this.literal(frame, node.range[0], node.range[1]),
      unresolved: "preserved",
    };
  }

  private *evaluateContent(
    node: SyntaxRecord,
    frame: Frame,
    context: CallContext,
    previousChar: string,
  ): Task<WikitextOutput> {
    const [start, end] = node.range;
    if (!node.children.length) return this.literal(frame, start, end);
    const parts = new OutputBuffer(this.context.maxSegments);
    let cursor = start;
    let previous = previousChar;
    const children = Array.from(evaluationNodes(this.context.extensions, node));
    // 当前内容已选中，除原文标签外，每个直接调用都必须有记录，即使超限后保留原文。
    const available = this.context.maxInvocationRecords - this.invocations.length;
    if (
      !this.probe &&
      children.length > available &&
      children.filter((child) => child.type !== "ext").length > available
    )
      throw sourceGraphOverflow("invocation", this.context.maxInvocationRecords);
    let i = 0;
    const lookahead =
      !this.probe && children.length > 1
        ? () => this.probeSiblings(children, i + 1, frame, context, previous)
        : undefined;
    for (; i < children.length; i++) {
      if (this.probe && this.probeExhausted()) return PENDING_OUTPUT;
      const child = children[i]!;
      if (child.range[0] > cursor) {
        parts.append(this.literal(frame, cursor, child.range[0]));
        previous = frame.source.text[child.range[0] - 1]!;
      }
      let output: WikitextOutput;
      if (child.type === "ext") {
        output = this.literal(frame, child.range[0], child.range[1], frame.rawScope.id(child));
      } else {
        if (lookahead) this.lookahead.push(lookahead);
        output = yield this.evaluateCall(child, frame, context, previous);
        if (lookahead) this.lookahead.pop();
      }
      parts.append(output);
      const last = output.pieces.at(-1);
      if (last && last.text) {
        previous = last.text.slice(-1);
      }
      cursor = child.range[1];
    }
    if (end > cursor) {
      parts.append(this.literal(frame, cursor, end));
    }
    return parts;
  }

  /** 剩余额度和诊断由正式求值确认。没有调用额度时停止收集后续请求。 */
  private probeExhausted(): boolean {
    return this.invocationsUsed >= this.context.maxInvocations;
  }

  private reuseProbe(cost: ProbeCost): boolean {
    const probe = this.probe!;
    if (
      this.invocationsUsed + cost.calls > this.context.maxInvocations ||
      probe.count + cost.calls > this.context.maxInvocationRecords ||
      this.remainingLength < cost.length
    )
      return false;
    this.invocationsUsed += cost.calls;
    probe.count += cost.calls;
    this.remainingLength -= cost.length;
    return true;
  }

  /** 同轮中，正文里连续相同的模板只需探测一次。不得复用调用记录、参数值或实际输出。 */
  private probeSiblings(
    children: readonly SyntaxRecord[],
    start: number,
    frame: Frame,
    context: CallContext,
    previous: string,
  ): void {
    const source = frame.source.text;
    const probe = this.probe!;
    let repeat: (ProbeCost & { text: string; before: string; after: string }) | undefined;
    for (let i = start; i < children.length && !this.probeExhausted(); i++) {
      const node = children[i]!;
      if (node.range[0] > children[i - 1]!.range[1]) previous = source[node.range[0] - 1]!;
      if (node.type === "ext") {
        previous = source[node.range[1] - 1]!;
        continue;
      }
      // 未绑定实参时，内置解析器识别的同文模板可复用本次探测成本。
      const text =
        !frame.args && this.context.scannedCalls && node.type === "template"
          ? source.slice(...node.range)
          : undefined;
      if (repeat && repeat.text === text && repeat.before === previous && this.reuseProbe(repeat)) {
        previous = repeat.after;
        continue;
      }
      const before = previous;
      const used = this.invocationsUsed;
      const count = probe.count;
      const remaining = this.remainingLength;
      const result = advance([this.evaluateCall(node, frame, context, previous)])!;
      previous = result.pieces.at(-1)?.text.slice(-1) ?? previous;
      const calls = this.invocationsUsed - used;
      repeat =
        text && calls === probe.count - count && this.remainingLength >= 0
          ? { text, before, after: previous, calls, length: remaining - this.remainingLength }
          : undefined;
    }
  }

  private literal(frame: Frame, start: number, end: number, rawId?: symbol): WikitextOutput {
    if (end <= start) {
      return EMPTY_OUTPUT;
    }
    return literalOutput(
      frame.source.text.slice(start, end),
      this.callSpan(frame, start, end),
      rawId,
    );
  }

  private beginCall(node: SyntaxRecord, frame: Frame, context: CallContext): InvocationDraft {
    const count = this.probe?.count ?? this.invocations.length;
    if (count >= this.context.maxInvocationRecords) {
      throw sourceGraphOverflow("invocation", this.context.maxInvocationRecords);
    }
    const kind: WikitextInvocationKind =
      node.type === "template"
        ? "template"
        : node.type === "magic-word"
          ? "parserFunction"
          : "argument";
    const draft: InvocationDraft = {
      id: `call-${count + 1}`,
      kind,
      name: stringProp(node, "name") ?? "",
      scopeId: frame.scopeId,
      ...(context.parentInvocationId === undefined ? {} : { parentId: context.parentInvocationId }),
      sourceId: frame.source.id,
      start: node.range[0],
      end: node.range[1],
      status: "expanded",
    };
    if (this.probe) this.probe.count++;
    else this.invocations.push(draft);
    return draft;
  }

  private *evaluateCall(
    node: SyntaxRecord,
    frame: Frame,
    context: CallContext,
    previousChar: string,
  ): Task<WikitextOutput> {
    const draft = this.beginCall(node, frame, context);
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
        ? yield* this.evaluateTemplate(node, frame, draft, inner)
        : node.type === "magic-word"
          ? yield* this.evaluateMagicWord(node, frame, draft, inner)
          : yield* this.evaluateArgument(node, frame, draft, inner, previousChar);

    if (raw?.unresolved === "pending") return PENDING_OUTPUT;
    let length = raw?.length ?? 0;
    const prependNewline =
      raw &&
      length <= this.remainingLength &&
      node.type !== "arg" &&
      implicitNewline(raw, previousChar, node.type === "template");
    if (prependNewline) length++;
    if (!raw || length > this.remainingLength) {
      // 提前拒绝和生成后超限都耗尽剩余预算。保留的调用原文仍受整页硬上限约束。
      this.remainingLength = -1;
      return this.budgetFailure(
        "LENGTH_BUDGET_EXCEEDED",
        `Template expansion exceeds the length limit of ${this.context.maxLength}.`,
        draft,
        frame,
        node,
      );
    }

    this.remainingLength -= length;
    const { maxSegments } = this.context;
    let output = raw;
    if (prependNewline) {
      const prefixed = new OutputBuffer(maxSegments);
      prefixed.append(generatedOutput("\n"));
      prefixed.append(raw);
      output = prefixed;
    }
    return tagInvocation(output, draft.id, maxSegments);
  }

  private *evaluateTemplate(
    node: SyntaxRecord,
    frame: Frame,
    draft: InvocationDraft,
    context: CallContext,
  ): Task<WikitextOutput> {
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

    const name = yield* this.resolveTemplateName(node, frame, context);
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

    let program = this.context.program(title);
    while (!program) {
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
      if (this.probe) return PENDING_OUTPUT;
      yield undefined;
      program = this.context.program(title);
    }

    const bindings = this.buildBindings(node, frame);
    const templateFrame: Frame = {
      source: program.source,
      title,
      ancestors: [...frame.ancestors, title],
      scopeId: `scope:${draft.id}`,
      rawScope: bindings.length ? new RawScope() : frame.rawScope.child(title),
      ...(bindings.length
        ? { args: { bindings, slots: new Map(), names: new ArgumentKeys(), keys: "unread" } }
        : {}),
    };
    return yield* this.evaluateContent(program.syntax, templateFrame, context, "");
  }

  private *resolveTemplateName(
    node: SyntaxRecord,
    frame: Frame,
    context: CallContext,
  ): Task<{ text: string; title?: string } | "pending" | "preserved"> {
    const nameNode = findChild(node, "template-name");
    if (!nameNode) {
      return { text: "" };
    }
    const dynamic = needsEvaluation(this.context.extensions, nameNode);
    if (!dynamic) {
      const text = stripComments(
        frame.source.text.slice(nameNode.range[0], nameNode.range[1]),
      ).trim();
      const parsed = stringProp(node, "name");
      const title = parsed === undefined ? text : parsed;
      return { text, ...(title ? { title } : {}) };
    }
    const evaluated = yield* this.evaluateContent(nameNode, frame, context, "");
    if (evaluated.unresolved) return evaluated.unresolved;
    const text = plainText(evaluated, true).trim();
    if (!text) {
      return { text };
    }
    const title = this.context.normalizeTitle(text, frame.title ?? this.context.pageName);
    return { text, ...(title ? { title } : {}) };
  }

  private buildBindings(node: SyntaxRecord, caller: Frame): Binding[] {
    const bindings: Binding[] = [];
    let anonymous = 0;
    for (const parameter of node.children) {
      if (parameter.type !== "parameter") {
        continue;
      }
      const anonymousParam = parameter.props.anon === true;
      let key: string | undefined;
      let keyNode: SyntaxRecord | undefined;
      if (anonymousParam) {
        anonymous++;
        key = stringProp(parameter, "name") ?? String(anonymous);
      } else {
        keyNode = findChild(parameter, "parameter-key");
        if (!keyNode || !needsEvaluation(this.context.extensions, keyNode)) {
          key =
            stringProp(parameter, "name") ??
            (keyNode
              ? trimParameterName(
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

  /** 只合批已确定要读取的字段。等待一个字段时，后续字段的结果仍须按顺序重新确认。 */
  private *readField(
    fields: readonly (SyntaxRecord | undefined)[],
    index: number,
    end: number,
    frame: Frame,
    context: CallContext,
  ): Task<WikitextOutput> {
    const node = fields[index];
    if (!node) return EMPTY_OUTPUT;
    const lookahead = !this.probe && index + 1 < end;
    if (lookahead)
      this.lookahead.push(() => {
        for (let i = index + 1; i < end && !this.probeExhausted(); i++) {
          const sibling = fields[i];
          if (sibling) advance([this.evaluateContent(sibling, frame, context, "")]);
        }
      });
    const value = yield* this.evaluateContent(node, frame, context, "");
    if (lookahead) this.lookahead.pop();
    return value;
  }

  /** 参数名在首次读取时才求值，未使用的模板参数不触发解析。 */
  private *resolveArgument(
    frame: Frame,
    keyToRead: ArgumentKey,
    draft: InvocationDraft,
    context: CallContext,
  ): Task<ArgumentSlot | "pending" | undefined> {
    const args = frame.args;
    if (!args) {
      return undefined;
    }
    if (args.keys === "unread") {
      this.probe?.undo.push(() => {
        args.keys = "unread";
        args.slots.clear();
      });
      args.keys = "pending";
      let pending = false;
      let keys: (SyntaxRecord | undefined)[] | undefined;
      for (const [index, binding] of args.bindings.entries()) {
        let key: ArgumentKey | undefined = binding.key;
        if (binding.keyNode) {
          keys ??= args.bindings.map((item) => item.keyNode);
          const evaluated = yield* this.readField(
            keys,
            index,
            keys.length,
            binding.caller,
            context,
          );
          if (evaluated.unresolved === "pending") {
            // 键名可能覆盖任何已绑定的参数，不能提前读取旧值或默认值。
            pending = true;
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
          key = args.names.read(evaluated).key;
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
      if (!pending) args.keys = "resolved";
    }
    return args.keys === "pending" ? "pending" : args.slots.get(keyToRead);
  }

  private *evaluateArgument(
    node: SyntaxRecord,
    frame: Frame,
    draft: InvocationDraft,
    context: CallContext,
    previousChar: string,
  ): Task<WikitextOutput> {
    const nameNode = findChild(node, "arg-name");
    let key: ArgumentKey = "";
    if (nameNode) {
      if (needsEvaluation(this.context.extensions, nameNode)) {
        const evaluated = yield* this.evaluateContent(nameNode, frame, context, "");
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
        const resolved = (frame.args?.names ?? new ArgumentKeys()).read(evaluated);
        draft.name = resolved.name;
        key = resolved.key;
      } else {
        key = trimParameterName(
          stripComments(frame.source.text.slice(nameNode.range[0], nameNode.range[1])),
        );
        draft.name = key;
      }
    }

    const slot = yield* this.resolveArgument(frame, key, draft, context);
    if (slot === "pending") return PENDING_OUTPUT;
    if (slot) {
      if (!slot.cached) {
        this.probe?.undo.push(() => {
          delete slot.cached;
        });
        slot.cached = PENDING_OUTPUT;
        const value = yield* this.evaluateContent(
          slot.node,
          slot.frame,
          context,
          ARGUMENT_PREVIOUS_CHAR,
        );
        slot.cached = slot.trim ? trimOutput(value) : value;
      }
      return slot.cached;
    }

    const defaultNode = findChild(node, "arg-default");
    if (defaultNode) {
      return yield* this.evaluateContent(defaultNode, frame, context, previousChar);
    }
    // 既没有实参也没有默认值：原文保留，整次编译标记为 partial。
    draft.status = "preserved";
    draft.reason = "UNRESOLVED_DEPENDENCY";
    this.partial = true;
    return this.preserve(frame, node);
  }

  /** 参数求值也会消耗额度。函数在生成结果前检查剩余额度，超限时返回 undefined。 */
  private *evaluateMagicWord(
    node: SyntaxRecord,
    frame: Frame,
    draft: InvocationDraft,
    context: CallContext,
  ): Task<WikitextOutput | undefined> {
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
      return generatedOutput("|");
    }
    if (name === "=") {
      return generatedOutput("=");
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
    let pending = false;
    const evaluate = this.evaluateContent.bind(this);
    function* read(param: SyntaxRecord | undefined): Task<WikitextOutput> {
      if (!param) return EMPTY_OUTPUT;
      const output = yield* evaluate(param, frame, context, "");
      pending ||= output.unresolved === "pending";
      return output;
    }
    function* readValue(param: SyntaxRecord | undefined) {
      return trimOutput(yield* read(param));
    }
    function* readComparison(param: SyntaxRecord | undefined) {
      const output = yield* read(param);
      return output.unresolved ? undefined : comparisonValue(output);
    }
    const readField = this.readField.bind(this);
    function* readArg(index: number, groupEnd?: number) {
      const output = groupEnd
        ? yield* readField(params, index, groupEnd, frame, context)
        : yield* read(params[index]);
      pending ||= output.unresolved === "pending";
      return output.unresolved ? undefined : trimAscii(plainText(output));
    }
    function* readNumberArg(index: number, groupEnd?: number) {
      const text = yield* readArg(index, groupEnd);
      if (text === undefined) return undefined;
      const value = Number.parseInt(text, 10);
      return Number.isFinite(value) ? value : 0;
    }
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

    if (name === "if") {
      if (params.length <= 1) {
        return EMPTY_OUTPUT;
      }
      const condition = yield* read(params[0]);
      if (condition.unresolved) {
        return dependency();
      }
      const nonempty =
        condition.pieces.some((piece) => piece.rawId) || !isBlankAscii(plainText(condition));
      return yield* readValue(nonempty ? params[1] : params[2]);
    }

    if (name === "ifeq") {
      if (params.length < 3) {
        return EMPTY_OUTPUT;
      }
      const left = yield* readComparison(params[0]);
      if (left === undefined) {
        return dependency();
      }
      const right = yield* readComparison(params[1]);
      if (right === undefined) {
        return dependency();
      }
      const branch = equalValues(left, right) ? params[2] : params[3];
      return yield* readValue(branch);
    }

    if (name === "iferror") {
      const condition = yield* readValue(params[0]);
      if (condition.unresolved) {
        return dependency();
      }
      if (isErrorOutput(decodeHTMLStrict(plainText(condition)))) {
        return yield* readValue(params[1]);
      }
      if (params.length >= 3) {
        return yield* readValue(params[2]);
      }
      return condition;
    }

    if (name === "expr" || name === "ifexpr") {
      const expression = yield* read(params[0]);
      if (expression.unresolved) return dependency();
      const text = trimAscii(plainText(expression, true));
      const value = evaluateExpression(decodeHTMLStrict(text));
      if (value === undefined) {
        this.partial = true;
        this.diagnose("EXPRESSION_ERROR", `Expression could not be evaluated: ${text}`, anchor, {
          invocationId: draft.id,
        });
        const error = errorOutput(`Expression error: ${text}`, this.remainingLength);
        return error === undefined ? undefined : generatedOutput(error);
      }
      if (name === "expr") return generatedOutput(value);
      const branch = Number(value) !== 0 ? params[1] : params[2];
      return yield* readValue(branch);
    }

    if (name === "len") {
      const text = yield* readArg(0);
      if (text === undefined) {
        return dependency();
      }
      return generatedOutput(String(codePointLength(text)));
    }

    if (name === "sub") {
      const text = yield* readArg(0);
      if (text === undefined) {
        return dependency();
      }
      const start = yield* readNumberArg(1);
      if (start === undefined) {
        return dependency();
      }
      const lengthText = yield* readArg(2);
      if (lengthText === undefined) {
        return dependency();
      }
      const length = lengthText ? Number.parseInt(lengthText, 10) : undefined;
      return generatedOutput(
        substring(
          text,
          start,
          length !== undefined && Number.isFinite(length) ? length : undefined,
        ),
      );
    }

    if (name === "replace") {
      const text = yield* readArg(0, 3);
      const from = yield* readArg(1, 3);
      const to = yield* readArg(2);
      if (text === undefined || from === undefined || to === undefined) {
        return dependency();
      }
      const limitText = yield* readArg(3);
      if (limitText === undefined) return dependency();
      const limit = limitText ? Number.parseInt(limitText, 10) : -1;
      const output = replaceText(
        text,
        from,
        to,
        Number.isFinite(limit) ? limit : -1,
        this.remainingLength,
      );
      return output === undefined ? undefined : generatedOutput(output);
    }

    if (name === "titleparts") {
      const text = yield* readArg(0);
      if (text === undefined) {
        return dependency();
      }
      const count = yield* readNumberArg(1, 3);
      const first = yield* readNumberArg(2);
      if (count === undefined || first === undefined) return dependency();
      return generatedOutput(titleParts(text, count, first, this.context.siteTitle));
    }

    if (name === "padleft" || name === "padright") {
      const text = yield* readArg(0);
      if (text === undefined) {
        return dependency();
      }
      const length = yield* readNumberArg(1, 3);
      const padding = yield* readArg(2);
      if (length === undefined || padding === undefined) return dependency();
      const output = pad(
        text,
        length,
        padding,
        name === "padleft" ? "left" : "right",
        this.remainingLength,
      );
      return output === undefined ? undefined : generatedOutput(output);
    }

    if (name === "urlencode" || name === "urldecode") {
      const text = yield* readArg(0);
      if (text === undefined) {
        return dependency();
      }
      if (name === "urldecode") return generatedOutput(urlDecode(text));
      const mode = yield* readArg(1);
      if (mode === undefined) return dependency();
      const field = findChild(node, "magic-word-name");
      const alias =
        !params[1] &&
        field &&
        stripComments(frame.source.text.slice(...field.range))
          .trimStart()
          .startsWith("#");
      const encoded = urlEncode(text, this.remainingLength, alias ? undefined : mode.toUpperCase());
      if (encoded === undefined) return undefined;
      return encoded === null
        ? this.recover(
            "UNSUPPORTED_CALL",
            "urlencode received malformed UTF-16.",
            draft,
            frame,
            node,
          )
        : generatedOutput(encoded);
    }

    if (
      name === "lc" ||
      name === "uc" ||
      name === "lcfirst" ||
      name === "ucfirst" ||
      name === "trim"
    ) {
      const text = yield* readArg(0);
      if (text === undefined) {
        return dependency();
      }
      if (name === "lc") return generatedOutput(text.toLowerCase());
      if (name === "uc") return generatedOutput(text.toUpperCase());
      if (name === "trim") return generatedOutput(text.trim());
      const first = text.slice(0, text.codePointAt(0)! > 0xffff ? 2 : 1);
      const changed = name === "lcfirst" ? first.toLowerCase() : first.toUpperCase();
      return generatedOutput(changed + text.slice(first.length));
    }

    if (name === "tag") {
      const tagName = (yield* readArg(0))?.trim();
      if (tagName === undefined) {
        return dependency();
      }
      if (!TAG_NAME.test(tagName)) {
        return this.recover(
          "UNSUPPORTED_CALL",
          `#tag received an invalid tag name: ${tagName}`,
          draft,
          frame,
          node,
        );
      }
      const content = yield* readValue(params[1]);
      if (content.unresolved) {
        return dependency();
      }
      const attributes: Array<{ name: string; value: string }> = [];
      for (let index = 2; index < params.length; index++) {
        const param = params[index]!;
        let key: string | undefined;
        const field = findChild(param, "parameter-key");
        if (field && needsEvaluation(this.context.extensions, field)) {
          const evaluated = yield* readValue(field);
          if (evaluated.unresolved) return dependency();
          key = trimParameterName(plainText(evaluated, true));
        } else key = stringProp(param, "name");
        key = key?.trim();
        if (!key || !TAG_ATTRIBUTE.test(key)) continue;
        const value = yield* readValue(findChild(param, "parameter-value"));
        if (value.unresolved) {
          return dependency();
        }
        attributes.push({ name: key, value: outputText(value) });
      }
      const output = tagOutput(tagName, outputText(content), attributes, this.remainingLength);
      if (output === undefined) return undefined;
      return generatedOutput(
        output,
        isRawExtension(this.context.extensions, tagName) ? frame.rawScope.id(node) : undefined,
      );
    }

    return yield* switchBranch(params, readComparison, readValue, dependency, () => pending);
  }
}
