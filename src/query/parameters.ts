import type {
  WikitextFile,
  WikitextFileParameter,
  WikitextNode,
  WikitextParserFunction,
  WikitextTemplate,
  WikitextTemplateParameter,
} from "../ast/model";
import { toPlainText } from "./nodes";
import {
  FILE_ALIGNMENT_NAMES,
  FILE_FLAG_NAMES,
  FILE_FORMAT_NAMES,
  FILE_VERTICAL_ALIGNMENT_NAMES,
  parseFileSize,
} from "../ast/file-options";

/** 模板参数在渲染时使用的信息。 */
export interface WikitextParameter {
  /** 对应的语义参数节点。 */
  readonly node: WikitextTemplateParameter;
  /** 参数名；匿名参数使用解析器给出的序号。 */
  readonly name: string;
  /** 是否为匿名参数。 */
  readonly anonymous: boolean;
  /** 同名匿名参数中的序号（从 1 开始）。 */
  readonly index?: number;
}

/** 读取模板或解析器函数的全部参数；返回真实的可遍历子节点。 */
export function getTemplateParameters(
  node: WikitextTemplate | WikitextParserFunction,
): readonly WikitextParameter[] {
  const parameters: WikitextParameter[] = [];
  for (const child of node.children) {
    if (child.type !== "templateParameter") {
      continue;
    }
    parameters.push({
      node: child,
      name: child.name,
      anonymous: child.anonymous,
      ...(child.index === undefined ? {} : { index: child.index }),
    });
  }
  return parameters;
}

/** 文件节点派生出的渲染信息。 */
export interface WikitextFileInfo {
  /** 对应的语义节点。 */
  readonly node: WikitextFile;
  /** 去掉命名空间前缀的文件名。 */
  readonly name: string;
  /** 原始参数列表。 */
  readonly parameters: readonly WikitextFileParameter[];
  /** 说明文字的纯文本。 */
  readonly caption?: string;
  /** 说明文字对应的语义节点。 */
  readonly captionNodes: readonly WikitextNode[];
  readonly alt?: string;
  readonly link?: string;
  readonly lang?: string;
  readonly page?: string;
  readonly className?: string;
  /** upright 参数换算出的缩放倍数。 */
  readonly upright?: number;
  /** 宽度（像素）。 */
  readonly width?: number;
  /** 高度（像素）。 */
  readonly height?: number;
  /** 显示格式，例如 thumbnail、framed。 */
  readonly format?: string;
  /** 水平对齐方式。 */
  readonly alignment?: string;
  /** 垂直对齐方式。 */
  readonly verticalAlignment?: string;
  /** 是否带边框。 */
  readonly border: boolean;
}

/** 从语义 file 节点派生渲染信息，不重复保存说明文字子树。 */
export function getFileParameters(file: WikitextFile): WikitextFileInfo {
  const parameters = file.parameters;
  let size: ReturnType<typeof parseFileSize>;
  let upright: number | undefined;
  let alt: string | undefined;
  let link: string | undefined;
  let lang: string | undefined;
  let page: string | undefined;
  let className: string | undefined;
  let format: string | undefined;
  let alignment: string | undefined;
  let verticalAlignment: string | undefined;
  let border = false;
  // 从前到后覆盖同组参数，显式空值也参与覆盖。
  for (const { name, value } of parameters) {
    switch (name) {
      case "width":
        size = parseFileSize(value);
        break;
      case "upright":
        upright = Number.parseFloat(value);
        break;
      case "alt":
        alt = value;
        break;
      case "link":
        link = value;
        break;
      case "lang":
        lang = value;
        break;
      case "page":
        page = value;
        break;
      case "class":
        className = value;
        break;
      default:
        if (FILE_FORMAT_NAMES.has(name)) format = name;
        else if (FILE_ALIGNMENT_NAMES.has(name)) alignment = name;
        else if (FILE_VERTICAL_ALIGNMENT_NAMES.has(name)) verticalAlignment = name;
        else if (FILE_FLAG_NAMES.has(name)) border = true;
    }
  }
  const caption =
    file.captionKind === "none"
      ? undefined
      : file.children.map((child) => toPlainText(child)).join("");

  return {
    node: file,
    name: file.name,
    parameters,
    ...(caption === undefined ? {} : { caption }),
    captionNodes: file.children,
    ...(alt === undefined ? {} : { alt }),
    ...(link === undefined ? {} : { link }),
    ...(lang === undefined ? {} : { lang }),
    ...(page === undefined ? {} : { page }),
    ...(className === undefined ? {} : { className }),
    ...(upright !== undefined && Number.isFinite(upright) ? { upright } : {}),
    ...size,
    ...(format ? { format } : {}),
    ...(alignment ? { alignment } : {}),
    ...(verticalAlignment ? { verticalAlignment } : {}),
    border,
  };
}
