import { FILE_KEY_VALUE_KEYS, isBlockFileOption, parseFileSize } from "../ast/file-options";
import type {
  WikitextFileCaptionKind,
  WikitextFileParameter,
  WikitextSyntaxNode,
} from "../ast/model";
import { fileLinkRequest } from "../shared/title";
import { nodeLocation, type NormalizeContext } from "./context";
import { syntaxRaw, unqualifiedName } from "./fields";
import { decodeRawText } from "./text";

/** 普通文件还接受带空白的显式键值。画廊只接受扫描器识别出的站点选项。 */
const KEY_VALUE = /^[ \t]*([A-Za-z][\w-]*)[ \t]*=[ \t]*/u;
const TEXT_OPTIONS = new Set(["alt", "link", "class", "manualthumb"]);

function explicitKey(raw: string) {
  const match = KEY_VALUE.exec(raw);
  const name = match?.[1]?.toLowerCase();
  return match && name && FILE_KEY_VALUE_KEYS.has(name)
    ? { name, start: match[0].length }
    : undefined;
}

/** 分段只需识别布局关键字。参数值和说明子树在行内转换时读取一次。 */
export function isBlockFile(context: NormalizeContext, file: WikitextSyntaxNode): boolean {
  return file.children.some((child) => {
    if (child.type !== "image-parameter") return false;
    const key = child.props.name;
    const name = key === "caption" ? explicitKey(syntaxRaw(context, child))?.name : key;
    return typeof name === "string" && isBlockFileOption(name);
  });
}

/** 非文件画廊条目不消费图片参数，只保留最后一个普通字段。 */
export function galleryCaption(item: WikitextSyntaxNode): readonly WikitextSyntaxNode[] {
  for (let i = item.children.length - 1; i >= 0; i--) {
    const field = item.children[i]!;
    if (field.type === "image-parameter" && field.props.name === "caption") return field.children;
  }
  return [];
}

function fileOption(field: WikitextSyntaxNode, raw: string, gallery: boolean) {
  const name = typeof field.props.name === "string" ? field.props.name : "";
  if (name === "caption") {
    const key = gallery ? undefined : explicitKey(raw);
    return {
      name: key?.name ?? name,
      explicit: !!key,
      prefix: key?.start ?? 0,
      raw: raw.slice(key?.start ?? 0),
    };
  }
  // 标准尺寸保留单位。站点别名则按子节点范围读取值，支持前置和后置单位。
  if (name === "width" && parseFileSize(raw)) return { name, explicit: false, prefix: 0, raw };
  const first = field.children[0];
  const last = field.children.at(-1);
  if (first && last) {
    const start = first.range[0] - field.range[0];
    const end = last.range[1] - field.range[0];
    return {
      name,
      explicit: raw.slice(0, start).includes("="),
      prefix: 0,
      raw: raw.slice(start, end),
    };
  }
  // 开关没有值域，自定义适配器也可直接交付完整键值。
  const equals = raw.indexOf("=");
  return { name, explicit: equals >= 0, prefix: 0, raw: raw.slice(equals + 1) };
}

/** 保留实际内容的绝对区间，包括退回普通说明时重新显示的键或单位。 */
function textSlice(
  context: NormalizeContext,
  node: WikitextSyntaxNode,
  start: number,
  end: number,
): WikitextSyntaxNode {
  const range = [start, end] as const;
  return {
    id: node.id,
    type: "text",
    range,
    position: context.positions.position(range),
    props: { data: context.source.slice(start, end) },
    attributes: [],
    children: [],
  };
}

function valueNodes(context: NormalizeContext, field: WikitextSyntaxNode, prefix: number) {
  const nodes = field.children;
  const first = nodes[0];
  if (!prefix || !first) return nodes;
  const start = field.range[0] + prefix;
  if (start >= first.range[1]) return nodes.slice(1);
  return [textSlice(context, first, start, first.range[1]), ...nodes.slice(1)];
}

function wholeField(context: NormalizeContext, field: WikitextSyntaxNode) {
  const first = field.children[0];
  const last = field.children.at(-1);
  if (!first || !last) return [textSlice(context, field, ...field.range)];
  const nodes = [...field.children];
  if (first.range[0] > field.range[0])
    nodes.unshift(textSlice(context, field, field.range[0], first.range[0]));
  if (last.range[1] < field.range[1])
    nodes.push(textSlice(context, field, last.range[1], field.range[1]));
  return nodes;
}

export function readFileData(
  context: NormalizeContext,
  file: WikitextSyntaxNode,
  plainText: (nodes: readonly WikitextSyntaxNode[]) => string,
) {
  const parameters: WikitextFileParameter[] = [];
  const gallery = file.type === "gallery-image";
  let captionKind: WikitextFileCaptionKind = "none";
  let captionNodes: readonly WikitextSyntaxNode[] = [];
  for (const field of file.children) {
    if (field.type !== "image-parameter") continue;
    const { name, explicit, prefix, raw } = fileOption(field, syntaxRaw(context, field), gallery);
    if (name === "caption") {
      if (explicit || captionKind !== "explicit") {
        captionKind = explicit ? "explicit" : "unnamed";
        captionNodes = valueNodes(context, field, prefix);
      }
      continue;
    }
    if (!name || name === "invalid") continue;
    let value: string;
    if (TEXT_OPTIONS.has(name) && field.children.some((part) => part.type !== "text")) {
      // 对链接和格式取可见文字，未求值的模板与参数保留原文。
      const nodes = valueNodes(context, field, prefix).map((part) =>
        part.type === "template" || part.type === "arg" || part.type === "magic-word"
          ? textSlice(context, part, ...part.range)
          : part,
      );
      value = plainText(nodes);
    } else value = decodeRawText(raw).trim();
    if (
      (name === "width" && !parseFileSize(value)) ||
      (name === "link" && fileLinkRequest(value) === undefined)
    ) {
      if (!gallery && captionKind !== "explicit") {
        captionKind = "unnamed";
        captionNodes = wholeField(context, field);
      }
      continue;
    }
    parameters.push({ name, value, explicit, ...nodeLocation(context, { syntax: field }) });
  }
  return { name: unqualifiedName(file), parameters, captionKind, captionNodes };
}
