import { decodeHTMLStrict } from "entities";
import type { WikitextSyntaxNode } from "../ast/model";
import { EMPTY_OUTPUT, type WikitextOutput } from "../ast/sourceGraph/output";
import { trimAscii, trimEndAscii, trimStartAscii } from "../shared/whitespace";
import { findChild, stripComments } from "./syntax";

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
export function switchBranch(
  params: readonly WikitextSyntaxNode[],
  readComparison: (param: WikitextSyntaxNode | undefined) => Comparison | undefined,
  readValue: (param: WikitextSyntaxNode | undefined) => WikitextOutput,
  dependency: () => WikitextOutput,
): WikitextOutput {
  if (params.length <= 1) {
    return EMPTY_OUTPUT;
  }
  const value = readComparison(params[0]);
  if (value === undefined) return dependency();

  const readSwitchValue = (param: WikitextSyntaxNode): WikitextOutput =>
    readValue(findChild(param, "parameter-value"));

  let defaultParam: WikitextSyntaxNode | undefined;
  let found: 0 | 1 | 2 | 3 = 0;
  for (let index = 1; index < params.length; index++) {
    const param = params[index]!;
    if (param.props.anon === true) {
      if (index === params.length - 1) {
        return readValue(param);
      }
      const text = readComparison(param);
      if (text === undefined) {
        found = 3;
        continue;
      }
      if (text === "#default" && found < 2) {
        found = 1;
        continue;
      }
      if (equalValues(text, value)) {
        found = 2;
      }
      continue;
    }
    if (found === 2) {
      return readSwitchValue(param);
    }
    if (found === 3) {
      return dependency();
    }
    const text = readComparison(findChild(param, "parameter-key"));
    if (text === undefined) {
      return dependency();
    }
    if (equalValues(text, value)) {
      return readSwitchValue(param);
    }
    if (found === 1 || (typeof text === "string" && text.toLowerCase() === "#default")) {
      defaultParam = param;
      found = 0;
    }
  }
  if (defaultParam) {
    return readSwitchValue(defaultParam);
  }
  return EMPTY_OUTPUT;
}
