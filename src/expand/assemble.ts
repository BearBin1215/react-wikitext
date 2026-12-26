import type { WikitextSourceSpan } from "../ast/sourceGraph/types";
import type { SourceGraphBuilder } from "../ast/sourceGraph/graph";
import type { InvocationDraft } from "./evaluate";
import type { WikitextOutput, WikitextOutputMark } from "../ast/sourceGraph/output";

/** 把输出片段装配为展开源码，并记录片段关系与出现位置。 */
export function assemble(
  builder: SourceGraphBuilder,
  output: WikitextOutput,
  expandedId: string,
): void {
  let offset = 0;
  let occurrence = 0;
  for (const piece of output.pieces) {
    const length = piece.text.length;
    const to: WikitextSourceSpan = { sourceId: expandedId, start: offset, end: offset + length };
    const exact = piece.source !== undefined && piece.source.end - piece.source.start === length;
    if (exact) {
      builder.addSegment({
        kind: piece.invocationId === undefined ? "copy" : "value",
        from: piece.source,
        to,
        precision: "exact",
        ...(piece.invocationId === undefined ? {} : { invocationId: piece.invocationId }),
        occurrenceId: `${piece.invocationId ?? "page"}#${occurrence++}`,
      });
    } else {
      builder.addSegment({ kind: "generated", to, precision: "enclosing-invocation" });
    }
    offset += length;
  }
}

/** 同一实参的输出可能被多次引用。按出现顺序归集范围，再按求值顺序登记调用。 */
export function recordInvocations(
  builder: SourceGraphBuilder,
  drafts: readonly InvocationDraft[],
  marks: readonly WikitextOutputMark[],
  expandedId: string,
): void {
  const groups = new Map<string, WikitextSourceSpan[]>();
  for (const { invocationId, start, end } of marks) {
    const output = { sourceId: expandedId, start, end };
    const group = groups.get(invocationId);
    if (group) group.push(output);
    else groups.set(invocationId, [output]);
  }

  for (const draft of drafts) {
    const outputs = groups.get(draft.id) ?? [];
    builder.addInvocation({
      id: draft.id,
      kind: draft.kind,
      name: draft.name,
      scopeId: draft.scopeId,
      ...(draft.parentId === undefined ? {} : { parentId: draft.parentId }),
      sourceId: draft.sourceId,
      start: draft.start,
      end: draft.end,
      status: draft.status,
      outputs,
      ...(draft.templateTitle === undefined ? {} : { templateTitle: draft.templateTitle }),
      ...(draft.reason === undefined ? {} : { reason: draft.reason }),
    });
    // 同一实参两次出现之间的文字不属于它，空输出也只关联自己的位置。
    for (const [index, to] of outputs.entries()) {
      builder.addSegment({
        kind: "invocation",
        from: { sourceId: draft.sourceId, start: draft.start, end: draft.end },
        to,
        precision: "enclosing-invocation",
        invocationId: draft.id,
        ...(outputs.length > 1 ? { occurrenceId: `${draft.id}@${index}` } : {}),
      });
    }
  }
}
