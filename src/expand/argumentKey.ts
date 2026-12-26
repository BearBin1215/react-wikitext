import type { WikitextOutput } from "../ast/sourceGraph/output";
import { trimParameterName } from "../shared/template";
import { stripComments } from "../shared/comments";

/** 保护片段按身份匹配。前缀树只为含这类片段的键分配，避免保留字符与作者源码冲突。 */
class KeyPrefix {
  private parts?: Map<string | symbol, KeyPrefix>;

  append(part: string | symbol): KeyPrefix {
    this.parts ??= new Map();
    let next = this.parts.get(part);
    if (!next) {
      next = new KeyPrefix();
      this.parts.set(part, next);
    }
    return next;
  }
}

export type ArgumentKey = string | KeyPrefix;

/** 绑定和读取在同一参数作用域按身份匹配，调用记录始终使用可读名称。 */
export class ArgumentKeys {
  private root?: KeyPrefix;

  read(output: WikitextOutput): { name: string; key: ArgumentKey } {
    let prefix: KeyPrefix | undefined;
    let name = "";
    let text = "";
    for (const piece of output.pieces) {
      if (!piece.rawId) {
        // 参数名中的未闭合注释止于当前片段，不能跨过调用方文字寻找结束标记。
        text += stripComments(piece.text);
        continue;
      }
      if (!prefix) {
        this.root ??= new KeyPrefix();
        prefix = this.root;
        text = trimParameterName(text, "start");
      }
      prefix = prefix.append(text).append(piece.rawId);
      name += text + piece.text;
      text = "";
    }
    if (!prefix) {
      name = trimParameterName(text);
      return { name, key: name };
    }
    const suffix = trimParameterName(text, "end");
    return { name: name + suffix, key: prefix.append(suffix) };
  }
}
