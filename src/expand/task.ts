import { EMPTY_OUTPUT, type WikitextOutput } from "../core/source/output";

/** yield 子调用时将其压栈，yield undefined 时等待下一批模板。调用内部用 yield* 组合有限层的字段读取。 */
export type Task<T> = Generator<Task<WikitextOutput> | undefined, T, WikitextOutput>;

/** 只恢复栈顶的求值现场。嵌套调用的深度由展开预算控制，不占用 JavaScript 递归栈。 */
export function advance(stack: Task<WikitextOutput>[]): WikitextOutput | undefined {
  let output = EMPTY_OUTPUT;
  while (stack.length) {
    const step = stack[stack.length - 1]!.next(output);
    if (step.done) {
      stack.pop();
      output = step.value;
    } else if (step.value) {
      stack.push(step.value);
    } else return undefined;
  }
  return output;
}
