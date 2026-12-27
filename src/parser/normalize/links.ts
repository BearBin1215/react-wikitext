import { decodeHTMLStrict } from "entities";
import type { SyntaxRecord } from "../../syntax/model";
import type { WikitextRange } from "../../core/source/types";
import { stripComments } from "../../lexical/comments";
import { LINK_PARTS, type LinkExpression } from "../../ast/links";
import type { WikitextSiteTitle } from "../../ast/model";
import { decodeLinkTarget } from "../../core/url";
import type { NormalizeContext } from "./context";
import { syntaxText } from "./fields";

// 实体的首尾和内容都可能经过百分号转义。遇到另一个 & 或 ; 即停止，避免吞掉相邻实体。
const LINK_ENTITY = /(?:&|%26)(?:[#a-z\d]|%(?!26|3b)[\da-f]{2})+(?:;|%3b)/giu;

function linkEntity(match: string): string {
  const entity = decodeLinkTarget(match);
  const decoded = decodeHTMLStrict(entity);
  return decoded === entity ? match : decoded;
}

/** 宿主接收保留 URL 转义的目标。只折叠完整实体，实体内部的 # 不参与片段分隔。 */
export function linkLiteral(raw: string): string {
  const value = raw.replace(/\n/gu, " ");
  if (!value.includes("&") && !value.includes("%26")) return value;
  const target = value.includes("%")
    ? value.replace(LINK_ENTITY, linkEntity)
    : decodeHTMLStrict(value);
  if (target === value || !target.includes("%")) return target;
  const url = decodeLinkTarget(value);
  const plain = decodeHTMLStrict(url);
  if (plain === url) return value;
  if (decodeLinkTarget(target) === plain) return target;
  // &#37;41 或 %&#52;1 会拼出新的转义。保护字面百分号，保留原有的 %20、%23 等编码。
  const escaped = value.replace(/%(?![\da-f]{2})/giu, "%25").replace(LINK_ENTITY, (match) => {
    const decoded = linkEntity(match);
    return decoded === "%" ? "%25" : decoded;
  });
  // 非法 UTF-8 可能与实体组成同一串转义，仍以扫描器对整段文字的校验结果为准。
  return decodeLinkTarget(escaped) === plain ? escaped : plain.replaceAll("%", "%25");
}

/** MediaWiki 的 pipe trick：`[[Page (context)|]]` 显示 Page，命名空间不进入标签。 */
function pipeTrickLabel(target: string): string | undefined {
  if (target.includes("#")) {
    return undefined;
  }
  const text = target.startsWith(":") ? target.slice(1) : target;
  const colon = text.indexOf(":");
  const page = text.slice(colon >= 0 ? colon + 1 : 0);
  const opening = page.endsWith(")") ? "(" : page.endsWith("）") ? "（" : undefined;
  const index = opening ? page.indexOf(opening) : -1;
  const end = index > 0 && index < page.length - 2 ? index : page.search(/,[ \t]/u);
  return (end < 0 ? page : page.slice(0, end)).trim() || undefined;
}

interface LinkTarget {
  target: string;
  page?: string;
  siteTitle?: WikitextSiteTitle;
  fragment?: string;
  label?: string;
  data?: Record<string, LinkExpression[]>;
}

const FRAGMENT = /#|%23/u;

export function splitTarget(target: string, hash = target.search(FRAGMENT)): LinkTarget {
  if (hash < 0) return target ? { target, page: target } : { target };
  const page = target.slice(0, hash);
  const fragment = target.slice(hash + (target[hash] === "#" ? 1 : 3));
  return { target, ...(page ? { page } : {}), ...(fragment ? { fragment } : {}) };
}

/** 页名区间包括未注册的调用。片段不参与规范名构造，需另读其直接子节点。 */
function linkExpressions(field: SyntaxRecord): WikitextRange[] | undefined {
  let ranges: WikitextRange[] | undefined;
  for (const part of field.nameParts ?? []) {
    if (typeof part !== "string") (ranges ??= []).push(part);
  }
  const from = ranges?.at(-1)?.[1] ?? field.range[0];
  for (const child of field.children) {
    if (child.range[0] < from) continue;
    if (
      child.type === "template" ||
      child.type === "magic-word" ||
      child.type === "arg" ||
      child.type === "converter" ||
      child.type === "unparsed-call"
    ) {
      (ranges ??= []).push(child.range);
    }
  }
  return ranges;
}

/** 规范标题与路由页名分别保留。插件更改页名后，准备阶段将忽略原来的比较结果。 */
export function readLinkTarget(
  context: NormalizeContext,
  syntax: SyntaxRecord,
  field: SyntaxRecord,
  autoLabel?: "default" | "empty",
): LinkTarget {
  const result = routeTarget(context, field, autoLabel);
  const { name, self, relativeLabel, siteTitle } = syntax.props;
  if (siteTitle === true && typeof name === "string" && result.page) {
    result.siteTitle = {
      page: result.page,
      name: name.replaceAll("_", " "),
      ...(typeof self === "boolean" ? { self } : {}),
    };
    if (autoLabel === "default" && result.label && typeof relativeLabel === "string") {
      result.label = relativeLabel + result.label.slice(decodeLinkTarget(result.page).length);
    }
  }
  return result;
}

/** 只在外层文本里识别片段分隔符。路由保留百分号转义，自动标签只解码外层。 */
function routeTarget(
  context: NormalizeContext,
  field: SyntaxRecord,
  autoLabel?: "default" | "empty",
): LinkTarget {
  const single =
    field.children.length === 1 && field.children[0]!.type === "text" && !field.nameParts;
  const ranges = single ? undefined : linkExpressions(field);
  if (!ranges) {
    const result = splitTarget(linkLiteral(syntaxText(single ? field.children[0] : field)).trim());
    if (autoLabel) {
      const decoded = decodeLinkTarget(result.target);
      result.label =
        (autoLabel === "empty" ? pipeTrickLabel(decoded) : undefined) ?? decoded.replace(/^:/u, "");
    }
    return result;
  }
  let cursor = field.range[0];
  let next = 0;
  // 先合并控制标记两端的字面量，再解码可能被切开的实体和百分号转义。
  function literalUntil(end: number): string {
    let value = "";
    while (next < field.children.length && field.children[next]!.range[0] < end) {
      const child = field.children[next++]!;
      const [start, stop] = child.range;
      if (child.type !== "double-underscore" || start < cursor) continue;
      value += context.source.slice(cursor, start);
      cursor = stop;
    }
    return stripComments(value + context.source.slice(cursor, end), "keep");
  }
  let target = "";
  let label = "";
  let hash = -1;
  let fragmentStart = 0;
  const data: Record<string, LinkExpression[]> = {};
  for (let i = 0; i <= ranges.length; i++) {
    const range = ranges[i];
    let literal = linkLiteral(literalUntil(range?.[0] ?? field.range[1]));
    if (!i) literal = literal.trimStart();
    if (!range) literal = literal.trimEnd();
    if (hash < 0) {
      const index = literal.search(FRAGMENT);
      if (index >= 0) {
        hash = target.length + index;
        fragmentStart = hash + (literal[index] === "#" ? 1 : 3);
      }
    }
    target += literal;
    if (autoLabel) label += decodeLinkTarget(literal);
    if (range) {
      const key = hash < 0 ? LINK_PARTS.page : LINK_PARTS.fragment;
      (data[key] ??= []).push([target.length - fragmentStart, ...range]);
      const raw = context.source.slice(...range);
      target += raw;
      if (autoLabel) label += raw;
      cursor = range[1];
    }
  }
  const result = splitTarget(target, hash);
  result.data = data;
  // 动态目标中的冒号或括号可能属于内层表达式，不对它们执行 pipe trick。
  if (autoLabel) result.label = label.replace(/^:/u, "");
  return result;
}
