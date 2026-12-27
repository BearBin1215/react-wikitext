import { INVALID_TITLE_TEXT, RELATIVE_TITLE_SEGMENT, titleLiteral } from "../core/title";
import { decodeLinkTarget } from "../core/url";
import type { ParserConfig } from "./types";

/** 只解码外层字面量，页名、片段和自动标签各自决定如何显示其空白。 */
export function displayLinkParts(
  parts: readonly string[],
  format?: (literal: string) => string,
): string {
  let result = "";
  for (let i = 0; i < parts.length; i += 2) {
    const literal = decodeLinkTarget(parts[i]!);
    result += (format ? format(literal) : literal) + (parts[i + 1] ?? "");
  }
  return result;
}

/** Unicode 标题形式与大写形式不同，包括拉丁双字母、希腊下标和格鲁吉亚字母。 */
function titleCase(first: string, language?: string): string {
  if (first === "i" && language && /^(?:tr|az)(?:-|$)/iu.test(language)) return "İ";
  if (/^[\u10D0-\u10FF]$/u.test(first)) return first;
  const upper = first.toUpperCase();
  if (/^[ǄǇǊǱ]$/u.test(upper)) return String.fromCharCode(upper.charCodeAt(0) + 1);
  if (upper.length === first.length || first === "ŉ") return upper;
  if (upper.endsWith("Ι")) {
    const marked = upper.slice(0, -1) + "\u0345";
    return marked.includes("\u0342") ? marked : marked.normalize("NFC");
  }
  return upper[0]! + upper.slice(1).toLowerCase();
}

/** 只改变首个码点，保留其余字符的拼写。 */
export function titleFirstLetter(value: string, language?: string): string {
  if (!value) return value;
  const first = String.fromCodePoint(value.codePointAt(0)!);
  const head = titleCase(first, language);
  return head === first ? value : head + value.slice(first.length);
}

const aliases = new WeakMap<ParserConfig, Map<string, number>>();

/** 规范名也能作为命名空间前缀。显式别名覆盖同名的规范名，空格与下划线等价。 */
function namespaceId(config: ParserConfig, prefix: string): number | undefined {
  let byPrefix = aliases.get(config);
  if (!byPrefix) {
    byPrefix = new Map();
    for (const [id, name] of Object.entries(config.namespaces)) {
      byPrefix.set(titleLiteral(name).trim().toLowerCase(), Number(id));
    }
    for (const [name, id] of Object.entries(config.nsid)) {
      byPrefix.set(titleLiteral(name).trim().toLowerCase(), id);
    }
    aliases.set(config, byPrefix);
  }
  return byPrefix.get(prefix.trimEnd().toLowerCase());
}

/** 先判断尾斜线缩写，再折叠页名空白。标签中的下划线和空格保留原样。 */
function relativeTitle(
  config: ParserConfig,
  pageName: string,
  value: string,
  dynamic: boolean,
): { value: string; label?: string } | undefined {
  const enabled = config.subpageNamespaces;
  if (!enabled) return value.startsWith("/") ? { value: pageName + value } : undefined;
  const page = resolveTitle(config, pageName);
  if (!page || !enabled.includes(page.namespace)) return undefined;
  pageName = page.name.replaceAll("_", " ");
  let end = pageName.length;
  let start = 0;
  while (value.startsWith("../", start)) {
    end = pageName.lastIndexOf("/", end - 1);
    if (end <= (page.prefix ? page.prefix.length + 1 : 0)) return undefined;
    start += 3;
  }
  const from = start || 1;
  let stop = value.length;
  if (!dynamic) while (stop > from && value[stop - 1] === "/") stop--;
  const suffix = value.slice(from, stop);
  const full = pageName.slice(0, end) + (start && !suffix ? "" : "/" + suffix);
  const label = stop < value.length && suffix ? suffix : start || !suffix ? full : undefined;
  const title = titleLiteral(full);
  return { value: dynamic ? title : title.trimEnd(), label };
}

/** 调用方先按语境解码并去除片段。页名用于身份比较，路由和显示标签仍读取原文。 */
export function resolveTitle(
  config: ParserConfig,
  value: string,
  options: { pageName?: string; namespace?: number; dynamic?: boolean } = {},
) {
  const { pageName, dynamic = false } = options;
  const normalized = titleLiteral(value);
  const target = dynamic ? normalized.trimStart() : normalized.trim();
  if (!dynamic && INVALID_TITLE_TEXT.test(target)) return undefined;
  const escaped = target.startsWith(":");
  let name = escaped ? target.slice(1).trimStart() : target;
  if (name.startsWith(":")) return undefined;
  const path =
    pageName && config.subpageNamespaces && !dynamic ? value.replace(/^ +|(?<! ) +$/gu, "") : name;
  const relative =
    !escaped && pageName && (path.startsWith("/") || path.startsWith("../"))
      ? relativeTitle(config, pageName, path, dynamic)
      : undefined;
  if (relative) name = relative.value;
  let explicit: number | undefined;
  const colon = name.indexOf(":");
  if (colon > 0) {
    const prefix = name.slice(0, colon);
    explicit = namespaceId(config, relative ? titleLiteral(prefix) : prefix);
    if (explicit !== undefined) {
      name = name.slice(colon + 1).trimStart();
      if ((!name && !dynamic) || name.startsWith(":")) return undefined;
    }
  }
  const namespace = explicit ?? (escaped || relative ? 0 : (options.namespace ?? 0));
  if (!dynamic) {
    // 先检查未大写的页名。命名空间和片段不计入字节数，短标题无需分配编码缓冲区。
    const max = namespace === -1 ? 512 : 255;
    if (
      name.length > max ||
      (name.length * 3 > max && new TextEncoder().encode(name).length > max) ||
      RELATIVE_TITLE_SEGMENT.test(name)
    )
      return undefined;
  }
  const prefix = config.namespaces[namespace]?.replaceAll(" ", "_");
  if (config.capitalLinks !== false) name = titleFirstLetter(name, config.contentLanguage);
  if (prefix && (name || dynamic)) name = prefix + ":" + name;
  // 主命名空间也可声明非空别名，编号 0 不能区分显式前缀与无前缀的页名。
  const siteTitle = explicit !== undefined || !!(prefix || relative || config.contentLanguage);
  return { name: name.replaceAll(" ", "_"), namespace, prefix, escaped, relative, siteTitle };
}
