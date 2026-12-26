import type { ParserConfig } from "../../configs/types";
import { content, node, text, type ScanContext, type Token } from "./context";

interface ImageOption {
  name: string;
  prefix: string;
  suffix: string;
}

const options = new WeakMap<ParserConfig, ImageOption[]>();
const galleryOptions = new Set(["alt", "lang", "link", "page"]);

/** 文件选项的值可以在键名之后或单位之前。保留原始值的起止位置供模板展开。 */
function imageOptions(config: ParserConfig): ImageOption[] {
  const cached = options.get(config);
  if (cached) return cached;
  const rules: ImageOption[] = [];
  for (const [alias, name] of Object.entries(config.img)) {
    const marker = alias.indexOf("$1");
    if (marker < 0) continue;
    rules.push({ name, prefix: alias.slice(0, marker), suffix: alias.slice(marker + 2) });
  }
  options.set(config, rules);
  return rules;
}

function validOption(name: string, value: string, filename: string): boolean {
  const trimmed = value.trim();
  switch (name) {
    case "width":
      return (
        /^(?:\d+(?:x\d*)?|x\d+)$/u.test(trimmed) ||
        (trimmed.startsWith("{{") && trimmed.endsWith("}}"))
      );
    case "upright":
      return /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(trimmed);
    case "page":
      return /\.(?:pdf|djvu?)$/iu.test(filename) && /^\d+$/u.test(trimmed);
    case "lang":
      return /\.svg$/iu.test(filename);
    default:
      return true;
  }
}

function imageParameter(
  ctx: ScanContext,
  start: number,
  end: number,
  filename: string,
  gallery: boolean,
): Token {
  const { config, source } = ctx;
  const raw = source.slice(start, end);
  const trimmed = raw.trim();
  const flag = Object.hasOwn(config.img, trimmed) ? config.img[trimmed] : undefined;
  if (!gallery && flag && !trimmed.includes("$1")) {
    return node("image-parameter", start, end, [], { name: flag });
  }
  const contentStart = end - raw.trimStart().length;
  for (const { name, prefix, suffix } of imageOptions(config)) {
    // 画廊仅接受专用选项。普通文件的布局、尺寸等写法在这里属于图注。
    if (gallery && !galleryOptions.has(name)) continue;
    if (!trimmed.startsWith(prefix) || !trimmed.endsWith(suffix)) continue;
    const from = contentStart + prefix.length;
    const to = suffix ? contentStart + trimmed.length - suffix.length : end;
    if (from > to || !validOption(name, source.slice(from, to), filename)) continue;
    const children = from === to ? [text(source, from, to)] : content(from, to, "link");
    return node("image-parameter", start, end, children, { name });
  }
  // 说明中的链接、脚注和模板仍参与正文解析；无法识别的键交由语义层按原文处理。
  const caption = start === end ? [text(source, start, end)] : content(start, end);
  return node("image-parameter", start, end, caption, { name: "caption" });
}

export function* imageParameters(
  ctx: ScanContext,
  separators: number[],
  end: number,
  filename: string,
  gallery: boolean,
): Iterable<Token> {
  // 文件、目标与目标内容至少占三个节点，每个分隔符产生一个参数。
  ctx.requireNodes(3 + separators.length);
  for (let i = 0; i < separators.length; i++) {
    yield imageParameter(ctx, separators[i]! + 1, separators[i + 1] ?? end, filename, gallery);
  }
}
