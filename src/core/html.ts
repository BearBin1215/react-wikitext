/** HTML 属性；没有值的布尔属性用 null 表示。 */
export interface WikitextAttribute {
  readonly name: string;
  readonly value: string | null;
}

/**
 * wiki 渲染用到的 HTML 标签词表。
 *
 * 归一化按 `kind` 判断行内、块级与禁用标签，原文容器另行标记；
 * 清洗器与视图复用同一份标签白名单。词表统一在这里维护。
 *
 * 归一化和目录分段共用行内标签集合。
 * `WIKITEXT_TAG_NAMES` 供清洗器与视图使用。`plain` 表示只进白名单、不参与
 * 源码分类，通常是库生成的标签。
 */
type WikitextHtmlTagKind = "inline" | "block" | "void" | "banned" | "drop" | "plain";

type HtmlTagDefinition = readonly [WikitextHtmlTagKind, "raw"?];

// 键按字母序排列，派生出的标签集合与白名单顺序因此保持稳定。
const HTML_TAGS = {
  a: ["plain"],
  abbr: ["inline"],
  b: ["inline"],
  bdi: ["inline"],
  bdo: ["inline"],
  big: ["inline"],
  blockquote: ["block"],
  br: ["void"],
  button: ["banned"],
  caption: ["block"],
  center: ["block"],
  cite: ["inline"],
  code: ["inline"],
  data: ["inline"],
  dd: ["block"],
  del: ["inline"],
  details: ["plain"],
  dfn: ["inline"],
  div: ["block"],
  dl: ["block"],
  dt: ["block"],
  em: ["inline"],
  embed: ["banned"],
  figcaption: ["plain"],
  figure: ["plain"],
  font: ["inline"],
  form: ["banned"],
  h1: ["block"],
  h2: ["block"],
  h3: ["block"],
  h4: ["block"],
  h5: ["block"],
  h6: ["block"],
  hr: ["void"],
  i: ["inline"],
  iframe: ["banned"],
  img: ["void"],
  input: ["banned"],
  ins: ["inline"],
  kbd: ["inline"],
  li: ["block"],
  link: ["drop"],
  mark: ["inline"],
  math: ["banned"],
  meta: ["drop"],
  object: ["banned"],
  ol: ["block"],
  option: ["banned"],
  p: ["block"],
  pre: ["block", "raw"],
  q: ["inline"],
  rb: ["inline"],
  rp: ["inline"],
  rt: ["inline"],
  rtc: ["plain"],
  ruby: ["inline"],
  s: ["inline"],
  samp: ["inline"],
  script: ["banned"],
  section: ["plain"],
  select: ["banned"],
  small: ["inline"],
  span: ["inline"],
  strong: ["inline"],
  style: ["banned"],
  sub: ["inline"],
  summary: ["plain"],
  sup: ["inline"],
  svg: ["banned"],
  table: ["block"],
  tbody: ["plain"],
  td: ["block"],
  textarea: ["banned"],
  tfoot: ["plain"],
  th: ["block"],
  thead: ["plain"],
  time: ["inline"],
  tr: ["block"],
  u: ["inline"],
  ul: ["block"],
  var: ["inline"],
  wbr: ["void"],
} as const satisfies Record<string, HtmlTagDefinition>;

function tagsOfKind(kind: WikitextHtmlTagKind): string[] {
  return Object.entries(HTML_TAGS)
    .filter(([, definition]) => definition[0] === kind)
    .map(([tag]) => tag);
}

/** 允许出现在最终 HTML 中的标签；不含 banned 与 drop。 */
export const WIKITEXT_TAG_NAMES: readonly string[] = Object.entries(HTML_TAGS)
  .filter(([, definition]) => definition[0] !== "banned" && definition[0] !== "drop")
  .map(([tag]) => tag);

export const INLINE_HTML_TAGS: ReadonlySet<string> = new Set(tagsOfKind("inline"));
export const BLOCK_HTML_TAGS: ReadonlySet<string> = new Set(tagsOfKind("block"));
export const VOID_HTML_TAGS: ReadonlySet<string> = new Set(tagsOfKind("void"));
export const BANNED_HTML_TAGS: ReadonlySet<string> = new Set(tagsOfKind("banned"));
export const DROP_HTML_TAGS: ReadonlySet<string> = new Set(tagsOfKind("drop"));

/** 原文块级标签：内容保留原始空白，不按 wiki 结构解析。 */
export const RAW_TEXT_BLOCK_TAGS: ReadonlySet<string> = new Set(
  Object.entries(HTML_TAGS)
    .filter(([, definition]) => (definition as HtmlTagDefinition)[1] === "raw")
    .map(([tag]) => tag),
);
