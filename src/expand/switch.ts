import { decodeHTMLStrict } from "entities";
import type { SyntaxRecord } from "../syntax/model";
import { EMPTY_OUTPUT, type WikitextOutput } from "../core/source/output";
import { trimAscii, trimEndAscii, trimStartAscii } from "../core/whitespace";
import { stripComments } from "../lexical/comments";
import type { Task } from "./task";
import { findChild } from "./syntax";

type Comparison = string | (string | symbol)[];

/** 受保护的实参按片段身份比较。分段解码避免把原文两侧的文字拼成同一实体。 */
export function comparisonValue(output: WikitextOutput): Comparison {
  const parts: (string | symbol)[] = [];
  const text: string[] = [];
  for (const piece of output.pieces) {
    if (piece.rawId) {
      const prefix = decodeHTMLStrict(stripComments(text));
      parts.push(parts.length ? prefix : trimStartAscii(prefix), piece.rawId);
      text.length = 0;
    } else {
      text.push(piece.text);
    }
  }
  const tail = decodeHTMLStrict(stripComments(text));
  if (!parts.length) return trimAscii(tail);
  parts.push(trimEndAscii(tail));
  return parts;
}

// Number() 还接受全角空格、不换行空格和非十进制字面量。
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;

export function equalValues(left: Comparison, right: Comparison): boolean {
  if (typeof left === "string" && typeof right === "string") {
    return (
      left === right ||
      (DECIMAL.test(left) && DECIMAL.test(right) && Number(left) === Number(right))
    );
  }
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((part, index) => part === right[index])
  );
}

/** 匿名参数和具名参数的键依次参与匹配，只有选中的值才求值。 */
export function* switchBranch(
  params: readonly SyntaxRecord[],
  readComparison: (param: SyntaxRecord | undefined) => Task<Comparison | undefined>,
  readValue: (param: SyntaxRecord | undefined) => Task<WikitextOutput>,
  dependency: () => WikitextOutput,
  pending: () => boolean,
): Task<WikitextOutput> {
  if (params.length <= 1) {
    return EMPTY_OUTPUT;
  }
  const value = yield* readComparison(params[0]);
  if (value === undefined) return dependency();

  const readSwitchValue = (param: SyntaxRecord) => readValue(findChild(param, "parameter-value"));

  let defaultParam: SyntaxRecord | undefined;
  let group: "unmatched" | "default" | "matched" | "unresolved" = "unmatched";
  for (let index = 1; index < params.length; index++) {
    const param = params[index]!;
    if (param.props.anon === true) {
      if (index === params.length - 1) {
        return yield* readValue(param);
      }
      // 已命中的匿名键直接贯穿到下一个值，同组后续键不参与判断。
      if (group === "matched") continue;
      const text = yield* readComparison(param);
      if (text === undefined) {
        if (pending()) return dependency();
        group = "unresolved";
        continue;
      }
      if (text === "#default" && group !== "unresolved") {
        group = "default";
        continue;
      }
      if (equalValues(text, value)) {
        group = "matched";
      }
      continue;
    }
    if (group === "matched") {
      return yield* readSwitchValue(param);
    }
    if (group === "unresolved") {
      return dependency();
    }
    const text = yield* readComparison(findChild(param, "parameter-key"));
    if (text === undefined) {
      return dependency();
    }
    if (equalValues(text, value)) {
      return yield* readSwitchValue(param);
    }
    if (group === "default" || (typeof text === "string" && text.toLowerCase() === "#default")) {
      defaultParam = param;
      group = "unmatched";
    }
  }
  if (defaultParam) {
    return yield* readSwitchValue(defaultParam);
  }
  return EMPTY_OUTPUT;
}
