/** PHP round 先消除浮点运算在第 15 位有效数字以后的误差，再按指定位数向远离零的方向舍入中点。 */
function round(value: number, precision: number): number {
  if (value === 0) return value;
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

// MediaWiki 将字面量读作浮点数。trunc、mod 和逻辑运算产生整数，整数零没有负号。
// 保留运算结果的数值类型，以区分 -(trunc 1 - trunc 1) 和 -(trunc 1 - 1)。
type ResultKind = "integer" | "float" | "arithmetic";

function prefix(unary: (value: number) => number, kind: ResultKind = "float", precedence = 8) {
  return { precedence, unary, kind };
}

function infix(
  precedence: number,
  binary: (left: number, right: number) => number,
  kind: ResultKind = "arithmetic",
) {
  return { precedence, binary, kind };
}

type Operator = ReturnType<typeof prefix> | ReturnType<typeof infix> | "(";

// 科学计数运算 e 优先于前缀函数，正负号又优先于 e。
const PREFIX = new Map([
  ["+", prefix((value) => value, "arithmetic", 10)],
  ["-", prefix((value) => -value, "arithmetic", 10)],
  ["not", prefix((value) => Number(value === 0), "integer")],
  ["abs", prefix(Math.abs, "arithmetic")],
  ["floor", prefix(Math.floor)],
  ["ceil", prefix(Math.ceil)],
  ["trunc", prefix(Math.trunc, "integer")],
  ["sqrt", prefix(Math.sqrt)],
  ["ln", prefix(Math.log)],
  ["exp", prefix(Math.exp)],
  ["cos", prefix(Math.cos)],
  ["sin", prefix(Math.sin)],
  ["tan", prefix(Math.tan)],
  ["acos", prefix(Math.acos)],
  ["asin", prefix(Math.asin)],
  ["atan", prefix(Math.atan)],
]);

/** 同级二元运算符均左结合。 */
const INFIX = new Map([
  ["or", infix(1, (a, b) => Number(a !== 0 || b !== 0), "integer")],
  ["and", infix(2, (a, b) => Number(a !== 0 && b !== 0), "integer")],
  ["=", infix(3, (a, b) => Number(a === b), "integer")],
  ["!=", infix(3, (a, b) => Number(a !== b), "integer")],
  ["<>", infix(3, (a, b) => Number(a !== b), "integer")],
  ["<", infix(3, (a, b) => Number(a < b), "integer")],
  ["<=", infix(3, (a, b) => Number(a <= b), "integer")],
  [">", infix(3, (a, b) => Number(a > b), "integer")],
  [">=", infix(3, (a, b) => Number(a >= b), "integer")],
  ["round", infix(4, round, "float")],
  ["+", infix(5, (a, b) => a + b)],
  ["-", infix(5, (a, b) => a - b)],
  ["*", infix(6, (a, b) => a * b)],
  ["/", infix(6, (a, b) => a / b)],
  ["div", infix(6, (a, b) => a / b)],
  ["mod", infix(6, (a, b) => Math.trunc(a) % Math.trunc(b), "integer")],
  ["fmod", infix(6, (a, b) => a % b, "float")],
  ["^", infix(7, (a, b) => a ** b)],
  ["e", infix(9, (a, b) => a * 10 ** b)],
]);

/** 用显式栈处理括号和前缀运算，避免模板生成的长表达式耗尽调用栈。 */
function numericValue(input: string): number | undefined {
  const token = /\s+|\d+\.?\d*|\.\d+|[a-zA-Z]+|<=|>=|!=|<>|[()+*/^=<>-]/uy;
  const values: { value: number; integer: boolean }[] = [];
  const operators: Operator[] = [];
  const reduce = (minimum: number): boolean => {
    while (operators.length > 0) {
      const op = operators[operators.length - 1]!;
      if (op === "(" || op.precedence < minimum) break;
      operators.pop();
      const right = values.pop()!;
      let integerInputs = right.integer;
      let result: number;
      if ("unary" in op) {
        result = op.unary(right.value);
      } else {
        const left = values.pop()!;
        integerInputs = left.integer && right.integer;
        result = op.binary(left.value, right.value);
      }
      if (!Number.isFinite(result)) return false;
      const integer =
        op.kind === "integer" ||
        (op.kind === "arithmetic" && integerInputs && Number.isSafeInteger(result));
      values.push({ value: integer && result === 0 ? 0 : result, integer });
    }
    return true;
  };
  let needsValue = true;
  while (token.lastIndex < input.length) {
    const part = token.exec(input)?.[0].toLowerCase();
    if (part === undefined) return undefined;
    if (/^\s/u.test(part)) continue;
    if (needsValue) {
      const unary = PREFIX.get(part);
      if (part === "(" || unary) {
        operators.push(unary ?? "(");
        continue;
      }
      const value = part === "pi" ? Math.PI : part === "e" ? Math.E : Number(part);
      if (!Number.isFinite(value)) return undefined;
      values.push({ value, integer: false });
      needsValue = false;
    } else if (part === ")") {
      if (!reduce(0) || operators.pop() !== "(") return undefined;
    } else {
      const binary = INFIX.get(part);
      if (!binary || !reduce(binary.precedence)) return undefined;
      operators.push(binary);
      needsValue = true;
    }
  }
  return !needsValue && reduce(0) && operators.length === 0 && values.length === 1
    ? values[0]!.value
    : undefined;
}

/** toPrecision 在中点一律进位。先检查实际浮点值，避免把最短十进制表示末尾的 5 误判为中点。 */
function formatExpressionNumber(value: number): string {
  if (value === 0) return Object.is(value, -0) ? "-0" : "0";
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
  const value = numericValue(input);
  return value === undefined ? undefined : formatExpressionNumber(value);
}
