import { expr } from "wikiparser-node/dist/vendor/expr.js";

function numericValue(text: string): number | undefined {
  const value = expr(text);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** PHP round 先消除浮点运算在第 15 位有效数字以后的误差，再按指定位数向远离零的方向舍入中点。 */
function round(value: number, precision: number): number {
  if (value === 0) return 0;
  const places = Math.trunc(precision);
  const magnitude = Math.abs(value);
  const guard = 14 - Math.floor(Math.log10(magnitude));
  const scale = (digits: number) =>
    digits < 0 ? magnitude / 10 ** -digits : magnitude * 10 ** digits;
  const scaled =
    guard > places && guard - places < 15
      ? Math.floor(scale(guard) + 0.5) / 10 ** (guard - places)
      : scale(places);
  if (scaled >= 1e15) return value;
  const rounded = Number(`${Math.floor(scaled + 0.5)}e${-places}`);
  return Number.isFinite(rounded) ? Math.sign(value) * rounded : value;
}

// round 的优先级介于加减和比较之间。同级运算从左到右，其余运算仍由上游求值。
function evaluateLevel(text: string): number | undefined {
  const parts = text.split(/([<>=!]+|(?<![a-z])(?:and|or)(?![a-z]))/iu);
  for (let i = 0; i < parts.length; i += 2) {
    const operands = parts[i]!.split(/(?<![a-z])round(?![a-z])/iu);
    if (operands.length < 2) continue;
    let value = numericValue(operands[0]!);
    if (value === undefined) return undefined;
    for (let j = 1; j < operands.length; j++) {
      const precision = numericValue(operands[j]!);
      if (precision === undefined) return undefined;
      value = round(value, precision);
    }
    parts[i] = `(${value})`;
  }
  return numericValue(parts.join(""));
}

function evaluateRounds(input: string): number | undefined {
  const parents: string[] = [];
  let current = "";
  for (const part of input.split(/([()])/u)) {
    if (part === "(") {
      parents.push(current);
      current = "";
    } else if (part === ")") {
      const parent = parents.pop();
      if (parent === undefined) return undefined;
      const value = evaluateLevel(current);
      if (value === undefined) return undefined;
      current = `${parent}(${value})`;
    } else {
      current += part;
    }
  }
  return parents.length === 0 ? evaluateLevel(current) : undefined;
}

/** toPrecision 在中点一律进位。先检查实际浮点值，避免把最短十进制表示末尾的 5 误判为中点。 */
function formatExpressionNumber(value: number): string {
  // oxlint-disable-next-line oxc/number-arg-out-of-range -- ES2022 支持 100 位小数，足以区分中点两侧的浮点值。
  const tie = /^(-?\d\.\d{12}[02468])50+(e[+-]\d+)$/u.exec(value.toExponential(100));
  const rounded = Number(tie ? tie[1]! + tie[2]! : value.toPrecision(14));
  if (!Number.isFinite(rounded) || rounded === 0) return String(rounded);

  const scientific = rounded.toExponential(13);
  const exponent = Number(scientific.slice(scientific.indexOf("e") + 1));
  if (exponent < -4 || exponent >= 14) {
    const [coefficient, exponentText] = scientific.split("e");
    const trimmed = coefficient!.replace(/(\.\d*?[1-9])0+$/u, "$1").replace(/\.0+$/u, ".0");
    return trimmed + "E" + exponentText;
  }
  return String(rounded);
}

export function evaluateExpression(input: string): string | undefined {
  const value = /round/iu.test(input) ? evaluateRounds(input) : numericValue(input);
  return value === undefined ? undefined : formatExpressionNumber(value);
}
