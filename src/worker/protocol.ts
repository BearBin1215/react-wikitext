import type { WikitextSourceSpan } from "../core/source/types";
import type { WikitextCompileBudget, WikitextInput } from "../expand/types";
import type { SerializedWikitextRenderSnapshot } from "../snapshots/render";

/** 预览请求的有效编译选项；只描述可以跨线程传递的普通数据。 */
export interface WikitextPreviewCompileOptions {
  /** 页面上下文名；省略时使用输入键。 */
  readonly pageName?: string;
  /** 单次编译的展开预算。 */
  readonly budget?: WikitextCompileBudget;
  /** 是否要求执行端保留源码语法树。 */
  readonly retainSyntax?: boolean;
}

/** worker 的错误负载；只包含可序列化字段。 */
export interface WikitextWorkerErrorPayload {
  /** 失败类别；`WikitextError` 提供错误码，其他错误省略。 */
  readonly code?: string;
  /** 错误类名，例如 `WikitextParseError`。 */
  readonly name: string;
  /** 面向开发者的错误说明。 */
  readonly message: string;
  /** 失败位置与快照诊断使用同一 span 模型。 */
  readonly location?: WikitextSourceSpan;
}

/** 发给 worker 的消息。 */
export type WikitextWorkerRequest =
  | {
      readonly type: "compile";
      readonly id: string;
      readonly input: WikitextInput;
      readonly options?: WikitextPreviewCompileOptions;
    }
  | { readonly type: "cancel"; readonly id: string }
  | { readonly type: "dispose" };

/** worker 返回的消息。 */
export type WikitextWorkerResponse =
  | {
      readonly type: "result";
      readonly id: string;
      readonly snapshot: SerializedWikitextRenderSnapshot;
    }
  | { readonly type: "error"; readonly id: string; readonly error: WikitextWorkerErrorPayload }
  | { readonly type: "cancelled"; readonly id: string };

/** 主线程侧的 worker 形状。 */
export interface WikitextWorkerLike {
  postMessage(message: unknown): void;
  addEventListener<Type extends keyof WorkerEvents>(
    type: Type,
    listener: (event: WorkerEvents[Type]) => void,
  ): void;
  removeEventListener?: <Type extends keyof WorkerEvents>(
    type: Type,
    listener: (event: WorkerEvents[Type]) => void,
  ) => void;
  terminate?: () => void;
}

interface WorkerEvents {
  readonly message: { readonly data: unknown };
  readonly messageerror: { readonly data: unknown };
  readonly error: { readonly message?: string };
}

/** worker 全局作用域形状；作用域侧没有 `terminate`。 */
export interface WikitextWorkerScopeLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener?: (
    type: "message",
    listener: (event: { readonly data: unknown }) => void,
  ) => void;
}
