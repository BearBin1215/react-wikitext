# 渲染规范

文档类型：实现规范（Normative）

适用范围：语义 AST 的归一化结果、HAST 转换、最终整理、React 映射与安全规则。

公共组件与扩展点见[文档站 view 页面](../../website/docs/zh/api/view.mdx)与[react 页面](../../website/docs/zh/api/react.mdx)；测试分工见[开发约定](./development.md)；未实现能力见[路线图](./roadmap.md)。

本文只描述当前实现。支持的节点按规则渲染；未覆盖的语义结构降级为源码卡片，不猜测近似结构。与 MediaWiki 1.43 的已知差异集中记录在[路线图](./roadmap.md)的 §2.1 与 §3；本文只写当前行为，不逐条对照。

## 1. 原则

1. **React 元素优先**：不把 wikitext 或 parser 的 HTML 通过 `dangerouslySetInnerHTML` 注入。
2. **结构在语义阶段形成**：段落、列表项、表格行、配对后的 HTML 是语义 AST 结构，React 层不扫描源码。
3. **解析与展示分离**：源码语法树服务 playground 与 oracle；语义 AST 决定显示结构；HAST 是通用 HTML 中间层。
4. **不伪造展开结果**：模板、解析器函数、文件等没有求值的一律明确占位，不输出误导性内容；使用 `/expand` 时只有展开失败后保留的调用继续占位。
5. **未知节点可降级**：不认识的语义类型显示原始源码卡片，不抛错、不整页崩溃。
6. **安全边界清晰**：HTML 标签、属性、样式和 URL 都受白名单约束；最终 HAST 统一清洗。
7. **可覆盖**：HTML 标签和 wiki 语义结构提供分层组件覆盖点。
8. **不为保真牺牲可解释性**：不能安全或正确渲染的语法，明确展示源码。

## 2. 处理链

处理链与各阶段职责见[总体架构](./architecture.md#3-处理管线)。本规范从语义归一化的输出开始，覆盖到最终 HAST 与 React 映射。

## 3. 块级语义归一化

输入是源码语法树中非行内 token 的序列；输出是语义 AST 的块级节点。

### 3.1 段落与文本

- 一个 text token 可能包含多个段落（例如 `a\n\nb` 是单个 token），不能假设 token 与 `<p>` 1:1。
- 按物理行扫描 text token：行内单个换行折叠为空格；只含空格或制表符的行是空行。
- **行首空格预格式化**：删除注释后行首为空格（制表符不算）、行内没有块级 HTML 标签、且首个非空白内容不是 `{|` 时，该行进入预格式化；每行只去掉第一个前导空格，其余缩进与行尾空白保留。连续行合并为一个 `preformatted` 节点（HAST `<pre>`）；不含前导空格的空行结束预格式化，只含空格的行在已打开的 `<pre>` 内延续并贡献一个空行；注释独占行连同换行被吞并，不打断 `<pre>`。每个预格式化行保留自己的换行，节点末尾补一个换行。行内标记（粗体、链接、模板、行内 HTML）继续解析，不做转义。
- **预格式化范围**：`blockquote` 内容（含嵌套容器）禁用；wikitext 表格单元格与 `div`、`center` 容器启用，但单元格首行不参与判定（该行以表格标记开头）。
- 空行按 MediaWiki `BlockLevelPass` 规则计数：1 个空行普通分段；2 个空行把生成的 `lineBreak` 附着在下一段开头；3 个空行生成独立的 `lineBreak` 段落；之后每多 2 个空行增加一个 `lineBreak`，附着与独立交替（4 个为独立 + 附着，依此类推）。
- 行首空行与行末空行同样计数。文档根在末尾换行后补一个虚拟空行：末尾 1 个换行不分段，2–3 个换行生成 1 个 `<br>` 段落，4–5 个生成 2 个，依此类推；子容器不补计该虚拟空行。
- 注释独占行（允许前后空格或制表符，可连续多个注释）位于前一换行之后、行尾有换行时整行连同换行被吞并，不参与分段；文档第一行不吞并。该行的注释删除后，残留的空白与换行一并移除，不会折叠成多余空格；注释节点仍保留在语义树中。
- 类别行不进入正文，也不参与行级分段：MediaWiki 在处理内部链接时删除分类链接左侧的 `\n\s*`（`Parser::handleInternalLinks2`），本库同样把这段字符连同分类链接本身从文本片段、缩进预格式化判定与列表行扫描中剔除。行为开关行按空行处理。标题吸收的尾部换行（`heading-trail`）不产生 `lineBreak`。
- 连续的行内 token 与 text 行聚合为 `paragraph`；标题、列表、表格、水平线、重定向、块级 HTML、独占一行的块级结构会结束当前段落并清空待定的段落标签，其后的空行重新计数。
- 块级 HTML（开标签与未配对的闭合标签）、块级扩展标签与块级文件出现在一行中间时，段落从该行行首断开：此前各行组成一段，本行标签前后的文字与前面的段落分离，是否包成段落见下一条；标签前只剩空的行内元素（如未闭合的行内标签）时不生成段落。禁止标签对仍按标签位置结束段落；`<references/>` 由 HAST 阶段根据是否有列表输出决定段落边界。
- 散落文字（块级结构前后与块级结构之间的裸文本）是否包成段落由容器决定：文档根与 `blockquote` 内容包成 `paragraph`（对应 MediaWiki 的 HTML 整理阶段只为 body/blockquote 下的裸文本补 `<p>`）；表格单元格与 `blockquote` 以外的块级 HTML 容器内直接输出行内节点。散落文字会与后续仍含块级结构的行（中间至多隔一个空行）中标签前后的文字合并；遇到普通行、标题、列表、表格、预格式化或连续两个空行时，这段文字在所在行结束，后续内容另起段落。
- 空白文本不产生段落；只有空白缓冲时直接丢弃。
- 段落是语义节点，带 `origin` 合并区间；不写回源码语法树。空行生成的 `lineBreak` 不带 `origin`。

### 3.2 标题、水平线与重定向

- `heading` → `heading` 节点，`level` 限制在 1–6；标题内容走行内归一化。
- `hr` → `thematicBreak`。
- `redirect` token 转换为 `redirect` 节点；识别条件见[解析器接入 §4.2](./parser-integration.md#42-关键-token-事实)。
- HAST 阶段：如果根的第一个语义子节点是 `redirect`，只渲染重定向横幅并跳过后续正文；其他位置出现的 `redirect` 按横幅渲染。
- 横幅结构为 `div.redirectMsg.wikitext-redirect[role="note"]`，内部依次是 `p.wikitext-redirect__label`（文案后带冒号）、`ul.redirectText.wikitext-redirect__list > li` 与目标元素；`resolveLink` 返回 `href` 时目标是 `a.wikitext-redirect__target`，否则是无地址 `span`；`title` 为目标页的规范化标题文本（不含片段，规则见 §6.1）。
- 重定向标签为规范化标题文本加片段（如 `#section`），不自动加载目标页。

### 3.3 列表

- 以源码行前缀 `^([*#;:]+)[ \t]*` 计算层级：
  - `*` → `<ul>`
  - `#` → `<ol>`
  - `;` → `<dl><dt>`
  - `:` → `<dl><dd>`
- 用字符栈比较相邻行的公共前缀，生成嵌套 `list` / `listItem` 或 `definitionList` / `definitionTerm` / `definitionDescription`。
- `;` 与 `:` 在同层交替时共用一个 `dl`；层级变化时，按 MediaWiki 的前缀匹配规则关闭或重开列表。例如 `; A\n:* a\n; B\n:* b` 生成并列的 `dl`，分别包含各自的词条和子列表。
- 同一行内容使用与该行 range 相交的语法子节点做行内归一化；标记本身不进入正文。
- **单行列表项**：只有以列表标记开头的行属于列表，其余行（空行、标题、表格、块级 HTML、段落文本等）一律结束列表，由块级规则另起段落或其他结构；紧跟的列表标记行开启新列表。在表格单元格内，列表扫描受单元格内容 range 限制。
- **注释行**：注释独占行不打断列表；列表内部的行首注释（位于标记之前）同样不阻止识别。列表内部的注释节点归入相邻列表项且不显示；列表开始之前与结束之后的注释不进入列表。注释行之后是空行或非列表行时，列表照常结束。
- **同行块级 HTML**：列表项行内完整开闭的块级 HTML（`div`、`p`、`blockquote`、`center`、`pre`、`table` 等）按块级归一化，作为列表项的子节点；块内仍按普通块级规则处理。未在同一行闭合的块级 HTML 仍按行内处理并降级为 `unknown`。同一行内未闭合的禁止标签会保持抑制状态，行内后续块级 HTML 不能绕过其内容丢弃。
- **定义列表拆分**：`;` 行的顶层 `:` 分隔符由语法树的 `dd` token 识别，不要求冒号两侧有空白；链接、URL、模板、HTML 标签属性中的冒号不参与拆分。`;name:Definition` 与 `; term : definition` 都生成 `dt` + `dd`，分隔冒号本身不进入正文。

### 3.4 表格

- `td[subtype=caption]` → `tableCaption`；全部表题与行按源码顺序保存在 `table.children` 中。wikitext caption 的属性（如 `align`）保存在 `tableCaption.attributes`，与源码 HTML caption 使用同一属性白名单。
- 连续的 `td` 单元格组成 `tableRow`；表题结束已有单元格的行，其后的单元格另起一行。显式 `tr` 的属性只用于它开始的行，不复制到表题之后；若表题出现在首个单元格之前，待开始的显式行仍保留这些属性。
- 显式 `tr` 只有在包含至少一个普通单元格时才生成 `tableRow`；空行或只含 caption 的行不产生行节点。被表题分开的行分别使用实际单元格的来源范围，首段保留显式行标记。
- 没有行标记且没有单元格的表格生成一个空行与空单元格，包括只有 caption 的情况；生成节点不伪造源码位置。
- `table-inter` 中的正文按源码位置保存在 `table.children` 中；其普通文本不包段落，空行不生成 `<br>`，行首空格不启用预格式化。HAST 按该顺序处理正文与行，再把散落内容移到当前表格之前，保持引用和匿名外链的编号顺序。嵌套表格的散落正文仍留在外层单元格内。
- 单元格内容按块级归一化，范围限制在单元格自身的源码区间。首行与单元格标记同处一行（对应 MediaWiki 的 `<td>`/`<th>` 开标签行）：内容直接作为行内节点输出，不包 `<p>`，也不参与行首空格预格式化。
- 单元格首行之后的非空续行按普通行规则分段：连续行合并为一个 `paragraph`；空行、列表、标题、块级结构、行首空格预格式化行照常生效，段落内换行折叠为空格。首行与续行的行内状态（如粗斜）互不影响。
- 续行中出现块级结构（块级 HTML、块级扩展与块级文件）时，标签前后的本行文字直接作为行内节点输出，不包 `<p>`；其后的普通行重新开始分段。`blockquote` 内的内容仍按自身规则包段落。
- caption 内容仍按行内归一化，不生成段落，也不参与行首空格预格式化。
- 表格属性、行属性、单元格属性从语法属性读取，保留原始 `WikitextAttribute`，安全过滤在 HAST 阶段完成。
- **wikitext 嵌套表格**：若表格源码范围内 `{|` 数量大于 1 且 `|}` 少于 `{|`，整张表转换为 `unknown`，`reason: "nestedTableUnsupported"`，不伪造嵌套结构。
- HTML `<table>` 嵌套由 HTML 块级配对处理，可正常渲染。

### 3.5 HTML 块

- 只有块级标签、禁止标签与 void `hr` 的开标签进入块级配对；行内标签留在行内状态机。
- 块级元素的配对规则见 [§10.2](#102-配对)。标题、水平线、表格、列表与块级扩展等结构保留在允许块级内容的容器内。
- 未找到闭合边界的块级标签延续到当前内容范围末尾，空行不结束容器。表格单元格等子范围仍限制配对；列表项只接收在同一行结束的块级 HTML（显式或隐式闭合），其余降级为源码卡片。`pre` 保留原始空白，不按 wiki 结构解析。
- 禁止标签转换为 `htmlElement`，`blocked: true`，内容整对丢弃。
- 未知 HTML 分类转换为 `unknown`，`parserType: "html"`，显示源码卡片。
- `meta`、`link` 不在解析器识别的 HTML 标签集合中，作为源码文本输出（与 MediaWiki 一致）。
- HTML 标签与原文容器的分类见 [`src/shared/html-tags.ts`](../../src/shared/html-tags.ts)。原文容器保留文字与空白；其他容器在包含块级结构时按块级归一化，否则按行内归一化。`blockquote` 始终按块级归一化并禁用缩进预格式化；`div`、`center` 含行首空格预格式化行时也按块级归一化。
- 源码 `p` 的内容按行内规则归一化。空引用列表不分段，非空引用列表由准备阶段复用 wiki 段落的分段规则；源码段落属性保留在分段后的 `p` 上。
- 按块级归一化的容器内容（`blockquote`、含块级结构或预格式化行的 `div`/`center`、HTML `td`/`th` 等）与根文档共用逐行状态机，但按容器类型处理散落文字：`blockquote` 包成段落，其他 HTML 容器保持行内输出；开闭标签所在行由容器边界显式标记，只有中间行按段落规则处理。省略结束标签的单元格继承父容器的闭合边界，直到 EOF 仍未闭合时续行按普通段落处理；其他未闭合的纯文本容器继续按行内内容处理。已知偏差见[路线图](./roadmap.md#21-空行与段落规则的已知偏差)。

### 3.6 块级扩展与独占一行结构

- `template`、`parserFunction` 只有在源码行上独占一行（允许行内前后空白）时才标记为块级；`file` 是否块级由格式与对齐决定（见 §6.3），块级文件即使出现在行中间也会拆成独立块，前后文字的段落归属按所在容器的散落文字规则处理（§3.1）。
- 块级扩展标签集合为 `pre`、`gallery`、`syntaxhighlight`、`imagemap`、`templatestyles`、`chem`、`score`、`timeline`、`mapframe`；它们无论出现在行内还是独立成行都标记为块级，未专门支持的标签按块级源码卡片展示。
- 不在块级集合且没有专门展示的扩展，独立成行时按块级源码卡片处理；其余情况保持行内。`nowiki`、`math` 独立成行时仍保持行内展示。

### 3.7 页面视图中的 include 标签

- 隐藏 `<includeonly>` 标签及其内容；未闭合时隐藏到源码末尾。去掉 `<noinclude>`、`<onlyinclude>` 标签后，其内容继续按普通 wikitext 渲染。
- 隐藏内容不进入语义树，也不参与标题、分类和引用收集；源码语法树保留原 token 与区间，见[解析器接入 §4.2](./parser-integration.md#42-关键-token-事实)。
- 列表前缀与缩进预格式化先删除行内的注释及 include 标签对应的不可见区间，再判断行首字符；include 标签独占行产生的空行仍参与分段，只有注释独占行会连同换行吞并。
- `nowiki`、`syntaxhighlight` 等原文扩展内的标签保留为字面文本。模板嵌入使用另一套过滤规则，见[模板与函数](../../website/docs/zh/guide/templates.mdx#支持的语法与函数)。

## 4. 行内语义归一化

- `text`：单换行折叠为空格，实体解码一次；值写入 `text.value`。
- `quote`：按 MediaWiki `Parser::doQuotes` 的逐行状态机处理：换行结束当前行的全部引号状态，行尾未闭合的引号自动关闭，因此可能产生空的 `<i></i>` / `<b></b>`。
  - 状态为 `i`、`b`、`ib`、`bi`，或五连引号等待闭合的暂存状态；粗体与斜体的嵌套顺序与 MediaWiki 一致（`''a'''b''''` → `<i>a<b>b'</b></i>`）。
  - 五连引号的嵌套顺序由闭合引号的位置决定（`<i><b>` 或 `<b><i>`）；行尾未闭合时输出 `<b><i>…</i></b>`。
  - 引号与行内 HTML 共用元素栈，链接等行内节点会写入当前打开的元素；关闭引号时，位于引号内的 HTML 元素一并关闭。
  - MediaWiki 对内部链接标签的整段文本执行 `doQuotes`，因此标签内的换行不结束引号状态（`[[A|''x\ny'']]` 为单个 `<i>`）。
- `html`：行内开/闭标签用栈配对，同名闭合弹出最近开标签；交错标签按就近匹配自动闭合；未闭合标签在块结束时自动闭合；void 标签直接生成自闭合元素；禁止标签进入抑制状态，内容不输出。
- `link`：内部链接生成 `link(kind: "internal", target, page?, fragment?)`；空标签在渲染期按 pipe trick 从页面标题提取（`[[Page (context)|]]` → `Page`，命名空间不进入标签），无法提取时回退为目标文本并去掉前导 `:`，不输出空链接。
- 没有显式标签（`[[Page]]`）时使用目标文本作为标签；目标带前导冒号时去掉该冒号，因此 `[[:Category:X]]` 显示 `Category:X`；`title` 使用规范化标题文本。
- 链接目标为空（`[[|x]]`）时不执行反向 pipe trick，目标保持为空，HAST 的 `title` 回退为文档页名。
- `]]` 之后紧邻的文本作为普通文本输出，不并入链接标签。
- `ext-link`：外链生成 `link(kind: "external")`；没有标签时保留空 children，由 HAST 阶段按文档顺序生成 `[N]` 和 `autonumber` class。
- `free-ext-link`：生成 `link(kind: "bareExternal")`，标签为 URL 文本。
- `template`：生成 `template`，参数作为可遍历的 `templateParameter` 子节点；匿名参数记录 1 基 `index`；`displayName` 去掉命名空间前缀。
- `magic-word`：生成 `parserFunction`，参数同样为 `templateParameter`。
- `arg`：生成 `argument`，`name` 为参数名，子节点为默认值。
- `file`：生成 `file`，结构化保存参数与说明内容；说明文字作为真实子树，不在多个字段重复保存。
- `ext`：`ref` 生成 `reference`；其余扩展（包括未专门支持的标签）生成 `extension`。
- `magic-link`：生成 `text`，按源码纯文本输出；`ISBN` / `RFC` / `PMID` 不生成外链。
- `category`、`double-underscore`、`comment`：生成 `category`、`behaviorSwitch`、`comment`，不进入正文。
- 其他未知 token：生成 `unknown`，保留 `parserType` 与源码值；不递归复制标记源码。
- 语言转换标记 `-{…}-` 仍作为未知 token 生成 `unknown` 源码卡片。

HTML 标记、属性 token、表格语法 token、列表标记等语法标记不会作为正文节点输出。列表标记 token 自带的尾随空白只有前缀正则消费的 ASCII 部分不进入正文，其余（如 U+3000）仍属于列表项内容。

段落、单元格、列表项与标题的边缘空白只裁剪 ASCII 空白，与 MediaWiki 的 `trim()` 一致；U+3000、U+00A0 等 Unicode 空白属于正文。裁剪边缘空白时跳过分类节点，分类节点本身保留在语义树中。

## 5. 语义节点到 HAST

| 语义节点 | 默认 HAST | 说明 |
| --- | --- | --- |
| `root` | 子节点序列 | 根不生成包裹元素；视图另加 `wikitext-view` 容器 |
| `paragraph` | `<p class="wikitext-paragraph">` | 段落内容递归 |
| `text` | text 节点 | 已解码，不二次解码 |
| `heading` | `<h1>`–`<h6 class="wikitext-heading">`，内部为 `<span class="mw-headline">` | 标题锚点在最终整理阶段写入 `span.mw-headline` 的 `id` |
| `strong` / `emphasis` | `<b>` / `<i>` | 引号状态机的输出；嵌套顺序由引号状态决定（`<i><b>` 或 `<b><i>`） |
| `thematicBreak` | `<hr class="wikitext-hr" data-node-id="…">` | |
| `lineBreak` | `<br>` | 由空行规则生成的换行；节点不带来源 |
| `preformatted` | `<pre class="wikitext-pre">` | 行首空格生成的预格式化；保留换行与缩进，子节点为行内节点 |
| `link` | `<a>` 或 `<span class="wikitext-link">` | 取决于 resolver 与 URL 校验；外链同时带 `wikitext-ext-link external text/free/autonumber`；目标等于当前页名的内部链接输出 `a.mw-selflink.selflink` 或 `a.mw-selflink-fragment` |
| `file` | `<figure>` / `<span class="wikitext-file">` | 由格式/对齐决定包装；带 `typeof`、`mw-default-size`、`mw-halign-*`；内层为说明页链接（`mw-file-description`）、`link=` 链接或无链接 `span`，授权图片附加 `mw-file-element` |
| `list` / `listItem` | `<ul>`/`<ol>` + `<li>` | 列表带 `wikitext-list--ul`/`wikitext-list--ol`，条目带 `wikitext-list__item` |
| `definitionList` / `definitionTerm` / `definitionDescription` | `<dl>` + `<dt>`/`<dd>` | class `wikitext-list--dl`；术语与说明带 `wikitext-list__item` |
| `table` / `tableCaption` / `tableRow` / `tableCell` | `<table>` + `<caption>`/`<tbody>`/`<tr>`/`<th>`/`<td>` | class 以 `tableLayout.ts` 与渲染测试为准 |
| `template` / `parserFunction` | `<details>` 或 `<span>` 占位 | 块级参数列表；行内 badge |
| `argument` | `<span class="wikitext-argument">` | 显示 `{{{name}}}` 与默认值 |
| `reference` | `<sup class="reference wikitext-ref">` + `cite-bracket` 编号链接 | Cite 1.43 id 规则；链接到文末 `cite_note-…`；`title` 为原始内容 |
| `extension` | 按名称映射 | `nowiki`/`pre`/`math`/`syntaxhighlight`/`gallery`/`references`/`poem` |
| `unknown` | `<section>`/`<span>` 源码卡片 | 嵌套表格使用 `wikitext-table--degraded` |
| `htmlElement` | 对应标签或禁止占位 | 块级加 `wikitext-html-block wikitext-html-{tag}`；h1–h6 另加 `wikitext-heading` 并参与锚点 |
| `redirect` | `<div class="redirectMsg wikitext-redirect">` | 横幅；内部为 `p.wikitext-redirect__label` + `ul.redirectText`；目标可经 `resolveLink` 生成 `<a>` |
| `code` | `<code>` | |
| `comment` | 不输出 | playground 仍可见 |
| `category` | 不输出 | 汇总到文末分类底栏 |
| `behaviorSwitch` | 不输出 | `toc` / `notoc` 控制目录 |

由语义节点转换出的元素或文本可通过 HAST `data.wikitext = { id, type, origin?, generated? }` 关联语义节点；需要源码定位的元素同时带 `data-node-id`。目录、引用区、分类底栏和填充单元格等生成结构不保证带这些标记。两者都由库生成，源码 HTML 无法注入。

`data-node-id` 是公开输出，不是内部调试属性：标题、链接、文件、模板、引用、列表、表格及其行/单元格、未知节点与重定向横幅都会写入，宿主页面可用于定位或高亮。playground 树行使用独立的 `data-tree-node-id`，与 `data-node-id` 分开；未带 `data-node-id` 的元素仍可通过 `data.wikitext.id` 关联语义节点。

## 6. 链接与图片

### 6.1 内部链接

默认渲染为不可导航文本：

```tsx
<span class="wikitext-link" title="Page" data-node-id="…">
  Label
</span>
```

`resolveLink` 返回 `href` 时才生成 `<a class="wikitext-link wikitext-link--resolved" href="…" title="Page" data-node-id="…">`。`href` 经 `sanitizeHref` 处理，`allowRelativeLinks` 默认开启。resolver 返回 `label` 时替换纯文本标签；只返回 `label` 时不生成链接。`title` 使用规范化标题文本（页面部分，不含 `#fragment`）：下划线与连续空白折叠为单个空格、去掉前导冒号、首字母大写；片段只进入 href。resolver 返回 `exists: false` 时追加 `new` class，并在 `title` 末尾追加 `labels.pageDoesNotExist`。`semanticComponents.link` 可替换整个链接结构（有 href 或降级文本都适用）。

**自链接**：目标页（不含片段）的规范化标题文本与解析时的 `pageName` 等价时按 MediaWiki 自链接渲染，不调用 `resolveLink`：`a.mw-selflink.selflink` 不带 `href` 与 `title`，带片段时输出 `a.mw-selflink-fragment` 并把片段按标题锚点规则编码进 `#fragment`；`Special:` 命名空间不参与自链接判定。命名空间别名规范化仍依赖站点配置，见[路线图](../roadmap.md#3-与-mediawiki-的其他已知渲染差异)。

### 6.2 外部链接与裸外链

- 仅允许 `http:`、`https:`、`mailto:`；协议相对链接补 `https:`。
- URL 先做实体解码、去除控制字符/首尾空白，再交给 `URL` 解析；拒绝 `javascript:`、`data:`、`vbscript:` 及混淆变体。
- 默认不调用 resolver 时，外链使用安全化后的源码 URL；无法安全解析时降级为 `<span class="wikitext-link wikitext-link--blocked">`。
- 外链 `<a>` 的 class 为 `wikitext-ext-link external text`（带标签的方括号外链）、`wikitext-ext-link external free`（裸 URL）或 `wikitext-ext-link external autonumber`（无标签的 `[url]` 按文档顺序生成 `[N]`）。编号独立于引用计数。
- 绝对 HTTP(S)/mailto 外链 `<a>` 默认只带 `rel="nofollow"`；`target` 由 `policy.externalLinkTarget` 决定，默认 `null`（不写 target），resolver 的 `target` 优先；`_blank` 时追加 `noreferrer noopener`。
- 相对链接在 `_blank` 时带 `noopener noreferrer`；语义外链在转换阶段产生的安全 token 会被最终整理保留。
- 最终整理会删除 `_blank`/`_self` 之外的目标，过滤未知 `rel` token，并对插件写入或修改的链接按同一规则补齐。

### 6.3 文件与图片

文件节点默认渲染占位；有 resolver 时按 MediaWiki 1.43 新媒体 DOM 输出。

块级（缩略图、framed、manualthumb 或任意 alignment）：

```tsx
<figure class="wikitext-file wikitext-file--block mw-halign-right" typeof="mw:File/Thumb" data-node-id="…">
  <a class="mw-file-description wikitext-file__link" href="…">
    <img class="wikitext-file__image mw-file-element" … />
  </a>
  <figcaption class="wikitext-file__caption">说明文字</figcaption>
</figure>
```

行内（无缩略图/边框/对齐）：

```tsx
<span class="wikitext-file wikitext-file--inline mw-default-size" typeof="mw:File" data-node-id="…">
  <a class="mw-file-description wikitext-file__link" href="…">
    <img class="wikitext-file__image mw-file-element" … />
  </a>
</span>
```

- 块级判定与 MediaWiki 一致：`thumbnail`、`framed`、`manualthumb` 或任意 `alignment`；行内缩略图不留在 `<p>` 内。块级图片的拆分与段落归属见 §3.6。
- `typeof` 依次为 `mw:File/Thumb`、`mw:File/Frame`、`mw:File/Frameless`、`mw:File`。
- `mw-default-size` 按 wikitext 源码判断：没有写出有效宽度（大于 0）且不是 `framed`/`manualthumb` 时追加，resolver 返回的最终宽度不影响该判断。有 `alignment` 时追加 `mw-halign-{alignment}`，`class=` 参数作为附加 class。
- 块级始终输出 `figcaption`（没有说明时为空）；行内不显示说明文字，说明只参与 `alt` 与 `title`。
- 没有 `link=` 时，默认说明页链接由 `resolveLink` 解析 `File:{name}` 得到，命中时包在 `a.mw-file-description.wikitext-file__link` 中；没有 resolver 时不生成说明页链接。
- `link=` 与 MediaWiki 1.43 一致：空值不生成链接，图片改由 `span` 包裹，行内图片没有可见说明时说明文字成为该 `span` 的 `title` 提示；URL（含协议相对地址）视为外链，直接使用或由 `resolveLink` 改写，锚点不带 `mw-file-description`；其余值按内部标题解析，先做百分号解码并拆出片段，经 `resolveLink` 得到地址，`title` 取说明文字（没有可见说明时）或目标页的规范化标题文本。
- `link=` 无法得到可用地址时不生成锚点，图片仍用 `span` 包裹；目标无法解析为标题（例如仅剩冒号）时回退到说明页链接。
- 图片未解析出地址时保持占位并忽略 `link=`，占位卡片仍按说明页链接处理，与 MediaWiki 的坏文件一致。
- 参数通过 `getFileParameters` 派生：格式、对齐、垂直对齐、宽高、`upright`、`alt`、`link`、`lang`、`page`、`class`、`border`。
- 宽高支持 `200px`、`200x100px`、仅高度 `x100px` 与本地化 `像素`/`ピクセル` 后缀；0 维度被丢弃，完全无效的尺寸按说明文字处理；resolver 的 width/height 优先，最终 clamp 到 1–4096。
- 只有 `resolveImage(request, context)` 返回 `src` 且通过 http/https 白名单（或显式允许相对图片）时才渲染 `<img class="wikitext-file__image mw-file-element" loading="lazy" decoding="async">`；`alt` 依次取 resolver 返回的 `alt`、`alt=` 参数、说明文字纯文本、文件名。
- 库不请求 `upload.wikimedia.org` 或任何远程资源；没有 resolver 时保持占位，授权图片由浏览器加载。
- 已解析的缩略图与 framed 图片使用 1.43 skinning 视觉：`display:table`、1px 边框与浅色背景、图片 3px 内边距、88.4% 说明文字、默认右浮动（RTL 左浮动）；显式 `mw-halign-*` 覆盖默认浮动。普通行内图片不套缩略图边框，`mw-image-border` 与 `mw-valign-*` 按 MediaWiki 规则生效。

### 6.4 图片授权

- 准备阶段记录 resolver 实际返回并通过校验的图片 `src`。
- 最终整理按来源判断 `<img>` 授权：resolver 产物使用 `authorizedImages`；源码 HTML 使用 `policy.allowSourceImages`；插件产物使用 `policy.allowPluginImages`。未授权图片被移除，若存在 `alt` 则保留为文本，并产生 `UNAUTHORIZED_IMAGE` 诊断。
- 插件不能用任意 `img` 绕过默认不出图策略；开启 `allowPluginImages` 也不会自动放行源码 HTML 图片。

## 7. 模板、解析器函数、参数与引用

### 7.1 模板

块级模板：

```tsx
<details class="wikitext-template wikitext-template--block" data-node-id="…">
  <summary class="wikitext-template__summary">Template not expanded: Infobox</summary>
  <ul class="wikitext-template__params">
    <li class="wikitext-template__param">
      <span class="wikitext-template__param-name">name</span>
      <span class="wikitext-template__param-eq">=</span>
      <span class="wikitext-template__param-value">value</span>
    </li>
  </ul>
</details>
```

- 独占一行时使用块级 `details/summary`；否则使用行内 badge `<span class="wikitext-template wikitext-template--inline">`，并带源码 `title`。
- 参数列表来自 `templateParameter` 子节点；匿名参数显示 1 基序号，具名参数显示 `name = value`。
- 参数值内部可能包含嵌套模板/链接，递归转换。
- 默认管线不猜测模板含义，不生成 Infobox 外观，不执行模板；需要展开时使用 `/expand`。
- 占位文案来自 `labels.templateNotExpanded`。

### 7.2 解析器函数与参数

- `parserFunction` 显示函数名与参数，明确“不求值”；块级使用 `<details class="wikitext-magic-word wikitext-magic-word--block">`，行内使用 `<span class="wikitext-magic-word">`，参数结构复用模板参数列表。
- `argument` 显示 `{{{name}}}`；有默认值时追加 `<span class="wikitext-argument__default"> ← …</span>`，默认值递归转换。
- 默认管线不执行 `#if`、`#switch` 等函数，也不求值 Lua；`/expand` 只展开受支持的纯 wikitext 函数。

### 7.3 展开后的文档

- `/expand` 的编译结果 `WikitextCompilation.snapshot` 已经过重新解析；展开产生的标题、段落、列表、表格、链接与 HTML 按本规范正常渲染，不进入模板占位。
- 展开阶段无法处理的调用、缺失模板、循环和预算超限通常保留原始调用文本，并继续使用模板、函数或参数占位；连保留源码都超过长度上限时整次抛错。
- 整体回退时 `snapshot` 使用原始 LF 快照（`status: "fallback"`，`attemptedSourceId` 指向被放弃的展开源），渲染结果与未展开时一致；展开诊断仍会进入渲染诊断。
- 展开结果和模板源码都不跳过语义归一化、HAST 转换与最终清洗。
- `{{!}}` 与 `{{=}}` 在展开阶段变成普通字符，因此不会改变参数分隔，也不会产生额外的占位节点。
- 纯函数范围包括 `#if`、`#ifeq`、`#switch`、`#iferror`、`#expr`、`#ifexpr`、`#len`、`#sub`、`#replace`、`#titleparts`、`#padleft`、`#padright`、`#urlencode`、`#urldecode`、`#lc`、`#uc`、`#lcfirst`、`#ucfirst`、`#trim` 与 `#tag`；表达式错误产生 `EXPRESSION_ERROR`。`#invoke`、`#time`、`#ifexist` 等站点状态函数保留原文并产生 `UNSUPPORTED_CALL`。
- `#expr` 复用上游的 MediaWiki 表达式求值器：支持 `+ - * / div mod fmod ^ round e`、比较运算、`and`/`or`/`not` 与数学函数；`^` 左结合，`round` 的优先级低于 `+`/`-`，`div` 是 `/` 的别名。`%` 不是 MediaWiki 运算符，按表达式错误处理。结果格式化为最多 14 位有效数字的紧凑数字字符串；结果为非有限数时同样产生 `EXPRESSION_ERROR`。
- 展开诊断在视图层没有专门组件；宿主通过 `snapshot.diagnostics` 与 `snapshot.graph.invocations` 定位保留调用。

### 7.4 引用

- 正文引用在各自分组中编号，输出为 `sup.reference.wikitext-ref`，点击序号可跳到脚注。非默认分组的序号带组名，例如 `g 1`。链接的可读名称由 `labels.reference` 与该序号组成。上标的 `title` 使用解码后的脚注定义源码。
- 命名引用在本组当前批次中复用编号；正文或列表内定义可以补齐本批次尚缺的正文。相同源码的定义可重复使用；同名不同内容时保留首次定义，在脚注末尾显示错误并报告 `REFERENCE_DUPLICATE_DEFINITION`。仍缺内容的命名引用在脚注处显示错误并报告 `REFERENCE_MISSING_CONTENT`。空的匿名引用不分配编号，原位显示错误。
- id 采用 Cite 1.43 的全局 key 规则：匿名引用为 `cite_note-{key}` / `cite_ref-{key}`；命名引用为 `cite_note-{name}-{key}` / `cite_ref-{name}_{key}-{occurrence}`（出现序号从 0 开始）。分组不进入 id；组内序号只用于显示。
- 每个 `<references>` 在转换时输出本组截至当前位置的脚注，并清空本组命名表与显示编号；全局 key 继续递增。没有匹配标记的引用放在正文之后、分类底栏之前。默认容器为 `div.mw-references-wrap.wikitext-references[role="doc-endnotes"] > ol.references`，脚注正文放在 `span.reference-text` 中；缺失正文的错误直接作为列表项内容。
- `<references>` 内定义只补齐此前使用过的同组命名引用。未指定 `group` 时继承外层分组。无名、空正文、未使用或分组冲突的定义在列表之后显示错误并报告 `REFERENCE_INVALID_DEFINITION`；非法参数报告 `REFERENCE_INVALID`。
- 空的 `<references>` 不产生输出，也不拆开行内段落；独占行时按空行参与连续空行计数。归一化在节点 `data.wikitextReferenceSpacing` 中记录相邻空行状态，HAST 转换按列表是否有输出合并空行并生成段落与 `br`。有列表时由 HAST 转换在标记处拆开段落，包含行内容器包住列表的情况。
- 回链位于引用内容之前：单个引用是 `↑` 链接；同一命名引用多次出现时按 `1.0`、`1.1` 顺序生成多个 `<sup>` 链接。回链链接同时带 `wikitext-references__backlink`、`role="doc-backlink"` 与可读名称；恢复快照时按列表项全局 key 对应上标，先移除旧回链再重建。每个上标关联自己的语义节点。
- 本批条目超过 10 个时引用区追加 `mw-references-columns`。`responsive="0"` 时直接输出带 `wikitext-references[role="doc-endnotes"]` 的 `ol.references`，不带分栏容器；其余属性值开启响应式布局。
- `dir` 大小写不敏感，只接受 `ltr` / `rtl`，脚注列表项带 `mw-cite-dir-ltr` / `mw-cite-dir-rtl`。`follow` 将正文接到此前同名脚注之后，不产生上标；找不到此前目标时保留独立的无编号续文，使用合法的 `li` 结构，不照搬 Cite 的 `ol > p`。
- 引用内容按语义子树渲染，这些节点进入 HAST 索引，`WikitextFragment` 可以渲染 `ref` 的子节点。非法嵌套显示 Cite 错误。错误文案由 `labels` 提供并按纯文本替换名称；保留 `error.mw-ext-cite-error` 与库错误样式。
- `semanticComponents.reference` 可替换 `<sup>`，并通过 `number` 读取序号；引用区仍会生成。`semanticComponents.extension` 覆盖其他扩展标签，不覆盖 `ref` 或 `references`。

### 7.5 目录

- 标题数达到默认阈值（4 个）时自动生成目录，放在首个标题所在的顶层块之前（标题可以位于块级 HTML 内）。
- 准备选项 `toc` 可以调整 `minHeadings`、`columns`（1–3）或设为 `false` 关闭全部目录；`minHeadings: 0` 表示只要有标题就生成。
- `__TOC__` 在标记位置强制生成目录，即使标题不足阈值；多个标记只取首个，其余占位被移除。占位可以位于 `<div>`、列表项或强调内，最终整理把首个占位替换为目录。
- `__FORCETOC__` 在不存在 `__TOC__` 时强制生成目录，但仍放在首个标题之前；`__NOEDITSECTION__` 不影响渲染，只产生 `BEHAVIOR_SWITCH_IGNORED` 信息诊断。
- 若存在 `__TOC__` 但没有任何占位能放下（例如被清洗移除），最终整理回退为自动目录，只要文档至少有一个标题。
- `__NOTOC__` 在任何位置都会关闭目录，优先级高于 `__TOC__`、`__FORCETOC__` 和自动目录；`toc: false` 优先级最高。
- 未展开的模板、解析器函数与参数中的魔术字不参与目录判断。没有标题时不输出目录。
- 目录只在最终整理阶段生成一次：`toHast` 只输出占位，阈值与放置都由 finalize 根据最终标题列表决定，包含层级、编号、文本和 `#逻辑锚点` 链接。
- 标题锚点的编码与去重规则见[定制指南](../../website/docs/zh/guide/customization.mdx#标题锚点)，编码实现见 [`anchors.ts`](../../src/hast/anchors.ts)。主锚点写入 `span.mw-headline`，备用锚点写入其前面的空 span；快照恢复时重新生成。
- 目录链接使用主锚点；自链接片段先解码一层 URL 编码。
- `headingIdStrategy: "none"` 时只显示文本，不生成链接。
- 目录条目文本是标题的纯文本；标题内的引用上标与行内标记不会在目录中保留结构。
- `columns > 1` 时目录根节点追加 `wikitext-toc--columns-N` class，由样式表实现多列。
- DOM 为 `div#toc.toc.wikitext-toc[role="navigation"][aria-labelledby="mw-toc-heading"][data-wikitext-toc="toc"]`；内部依次是 `input#toctogglecheckbox.toctogglecheckbox[type="checkbox"][role="button"]`、`div.toctitle.wikitext-toc__title`（内含 `h2#mw-toc-heading` 与 `span.toctogglespan > label.toctogglelabel[for="toctogglecheckbox"]`）和嵌套的 `ul.wikitext-toc__list`。条目使用 `li.toclevel-N.tocsection-M.wikitext-toc__item`，链接带 `wikitext-toc__link`，编号与文本分别是 `span.tocnumber.wikitext-toc__number`、`span.toctext.wikitext-toc__text`。
- 实例前缀由视图统一映射，同时覆盖 `id`、`for` 与 `aria-labelledby`；库不附带目录折叠脚本，折叠控件仅提供 MediaWiki 兼容 DOM。样式按 1.43 `toc` 模块：`display:table`、95% 字号、7px 内边距、居中标题、固定宽度折叠控件；复选框通过 CSS 切换目录显示，文案来自 `labels.tocHide` / `labels.tocShow`，可访问名称来自 `labels.tocToggle`。

### 7.6 分类

- `category` 不进入正文，按源码顺序汇总为文末分类底栏。
- 只收集不在未展开模板、解析器函数或参数内的分类节点。分类名去掉命名空间前缀，按规范化标题文本显示；`sortKey` 不显示。
- 底栏位于引用区之后，DOM 为 `div#catlinks.catlinks.wikitext-categories[role="navigation"][data-mw="interface"]`，内部为 `div#mw-normal-catlinks.mw-normal-catlinks.wikitext-categories__inner`、标题元素、`: ` 分隔与 `ul.wikitext-categories__list`。样式按 1.43 `interface.category`：浅色盒子、1px 边框、5px 内边距、行内列表与项间分隔线。
- 标题与分类项都尝试通过 `resolveLink` 解析：命中的标题是 `a.wikitext-categories__label`（目标 `Special:Categories`），分类项是 `a.wikitext-link.wikitext-categories__link`；没有地址时降级为同名 `span`。`title` 为规范化分类页名；`sortKey` 不显示。
- 隐藏分类依赖分类页数据，当前不区分，仍按普通分类输出。
- 标题文案来自 `labels.categories`；没有分类时不输出底栏。

## 8. 扩展标签

各扩展标签的输出实现在 `extensions.ts`，需要保持的约定：

- `nowiki` 只输出纯文本；`pre` 与 `syntaxhighlight` 使用 `pre` 元素，不做语法高亮。`pre` 的内部原文按纯文本保留，不处理其中的 `<nowiki>` 等标签。
- `poem` 输出 `div.poem`（用户 `class` 追加在 `poem` 之后，属性按 `div` 清洗），与 MediaWiki Poem 扩展一致：
  - 内容先去掉开头与结尾的一个换行，其余每个换行输出 `<br>` 加换行符；`----` 行之后的换行不输出 `<br>`。
  - 行首空格换成不换行空格；行首冒号且其后仍有非冒号内容时，把该行剩余内容包进 `span.mw-poem-indented`（`display: inline-block; margin-inline-start: {n}em`）。
  - 内部原文按 wikitext 解析，链接、引号、引用与行内 HTML 正常渲染；换行在解析前已换成 `<br>`，引号状态因此跨越诗行，`<br>` 留在未闭合的引号内。
  - 连续行内内容包进 `<p>`，块级元素单独成组；`compact` 属性时不包 `<p>`。
  - 诗内的标题、表格与列表标记按原文输出，不进入块级归一化，见[路线图](../roadmap.md#3-与-mediawiki-的其他已知渲染差异)。
- `gallery` 逐行经 `resolveImage` 出图，未授权时显示文件名与说明，DOM 为本库的 `figure` 结构。`gallery` 与 MediaWiki 一致：跳过空行、`#` 开头的注释行与文件名段含注释的行，并删除说明文字中的注释。
- `references` 见[引用](#74-引用)。`math` 将公式源码放进 `<code class="wikitext-math">`。
- 未专门支持的标签保留名称、属性与内部原文。渲染时显示源码卡片并报告 `EXTENSION_UNSUPPORTED`。
- `block` 对块级扩展标签始终为 `true`，其他标签只在独立成行时标记为块级。
- `semanticComponents.extension` 收到除 `ref` 外的扩展节点；`ref` 走 `reference`，`references` 占位不产生组件调用。

## 9. 表格细节

- wikitext 表格按语义树顺序输出 `<caption>` 与行；连续的行放入同一个 `<tbody>`，表题结束当前行组。引用和匿名外链在此遍历中编号，不因表题的位置而重排。显式空行被省略后没有任何行的表格不生成 `<tbody>`。空表格的生成行规则见 §3.4。
- 最终整理会为直接位于 `<table>` 下的连续行补充 `<tbody>`，使浏览器解析出的结构和 React 预期一致。该步骤也适用于插件输出和恢复的快照，并遵循 `policy.stripTags`。
- 只有源 `wikitable` class 套用 MediaWiki 网格视觉，普通 wikitext 表格保持浏览器默认外观；移动端表格可横向滚动。
- 表格布局在 HAST 阶段按逻辑网格计算：`colspan` 限制在空闲列区间内，wikitext 表格的 `rowspan` 限制在当前行组的剩余行数内，不跨越表题；所有行组共用列宽与单张表格的补位预算。源码 HTML `<table>` 的直接行也参与布局，因此作者写的 `rowspan` 可能被收敛到表格行数。
- 每行补足到最大逻辑列数，空位生成补位单元格；逻辑列数超过 100 或单表补位超过 1000 时只缩小 span，不补格。HTML 表格同样参与补位，补位格不带 `wikitext-table__cell` class，且不参与预算省略。
- 最终 HAST 超过预算时省略行末连续的空补位格并记录 `TABLE_FILLER_BUDGET_EXCEEDED`；省略后仍超限则整页准备失败。
- class 名称、补位属性与 HTML 表格的差异以 `tableLayout.ts` 与渲染测试为准。

## 10. HTML 白名单、配对与禁止内容

### 10.1 分类

标签分类与白名单定义在 [`src/shared/html-tags.ts`](../../src/shared/html-tags.ts)，属性清洗见 [`src/hast/sanitize.ts`](../../src/hast/sanitize.ts)。`meta` 与 `link` 由解析器保留为源码文本，不产生元素。脚本、表单、`iframe`/`object`/`embed`、SVG 与 MathML 等可执行或嵌入内容属于禁止项，整对丢弃并显示可读占位。未知但非危险的标签按源码卡片展示。

### 10.2 配对

- 行内标签的配对见 [§4](#4-行内语义归一化)，块级容器的内容归一化见 [§3.5](#35-html-块)。
- 源码块级 HTML 的配对由 [`normalize/html-pairing.ts`](../../src/normalize/html-pairing.ts) 查找边界：`p` 遇后续块级标签或 wiki 块结构结束；`li`、`dt`/`dd`、`tr`、`td`/`th` 在同一作用域中的后续兄弟开标签处结束。嵌套列表、定义列表与表格各自独立；禁止标签和原文容器内不应用这些规则。
- 隐式闭合不生成源码 token、不修改语法树坐标；后续开标签留给父容器处理。显式闭合退回最近的同名元素，交错行内标签不重建已关闭的格式元素。复杂结构的输出仍可能与浏览器的 HTML5 树构建结果不同。
- 不同名复杂交错无法安全展示时降级为源码卡片。

### 10.3 属性

允许的属性按标签定义在 `sanitize.ts`：通用属性为 `class`、`title`、`dir`、`lang`，表格、图片与 `ol`/`li`/`font` 另有专用集合，表格相关标签允许安全的 `data-*`。以下规则不可省略：

- `id` 不在白名单，直接丢弃，避免 DOM clobbering。
- `style` 只保留排版与外观的安全子集（含 `display` 与 `margin-inline-*`，poem 缩进 span 依赖它们）；`url(`、`expression(`、`var()`、`@import`、`!important`、反斜杠与尖括号等声明整条丢弃，并产生 `STYLE_DECLARATION_DROPPED`。
- 事件属性、`srcdoc` 与源码 `href`/`src` 不进入 HTML 白名单；链接和图片通过 wiki 语法与 resolver 处理。
- 属性值先做实体解码再校验，禁止实体编码的 `javascript:` 绕过 URL 检查；`colspan`/`rowspan` clamp 到 1–1000。
- `ol` 保留 `type`、`start`、`reversed`；`li` 保留 `type`、`value`；`font` 保留 `size`、`color`、`face`。清洗阶段只按属性名过滤，不校验取值，与 MediaWiki Sanitizer 一致。

## 11. 最终清洗与禁止内容

`prepareWikitext` 在 rehype 插件之后统一执行：

1. `sanitizeHast`：`hast-util-sanitize` + wiki schema。
2. `finalizeHast`：安全链接/图片属性、图片授权、引用 id、标题锚点与目录。wikitext 产物与 rehype 插件产物的链接/图片走同一规则：`allowRelativeLinks` / `allowRelativeImages` 在此时生效，外链补 `rel` 并按策略补 `target`，图片补 `loading`/`decoding`，未授权图片替换为 `alt` 文本并产生诊断。

清洗规则：

- 固定标签集合来自 `WIKITEXT_TAG_NAMES`，再加 `policy.extraTags`，减去 `policy.stripTags`。
- 属性白名单按标签细分；清洗 schema 允许 `data*`，源码 HTML 属性在提取阶段另行拒绝 `data-node-id`、`data-node-type`、`data-wikitext`、`data-wikitext-toc` 等库保留名称。
- `href` 协议 `http`/`https`/`mailto`；`src` 协议 `http`/`https`。
- `class` 只接受 `[A-Za-z0-9_-]` 安全字符集。
- 注释与 doctype 不输出；事件属性与源码 HTML 的 `id` 被移除；`style` 经安全子集过滤后保留。
- 禁止标签与 `stripTags` 中的内容不会成为真实元素；无法安全展示的源码使用可读占位。
- 最终整理删除非法 `target`，按绝对 HTTP(S)/mailto 与 `_blank` 规则补全 `rel`，删除未授权或不允许的相对图片，给所有图片设置 `loading="lazy"` 与 `decoding="async"`。

调用方不能把内容插到最终安全阶段之后；`/unified` 的 `createWikitextProcessor` 在内部追加最终阶段，宿主插件只能通过 `useWikitext` / `useHast` 注册在清洗之前。

## 12. React 映射、覆盖与错误隔离

### 12.1 组件优先级

1. 显式 `semanticComponents[type]` 替换整个语义结构。
2. 未替换时，默认 HAST 结构内部的 HTML 标签使用 `components[tag]`。
3. 都没有时使用原生元素。

- `semanticComponents.link` 同时覆盖有 href 与降级文本的链接。
- `semanticComponents.file` 替换整个文件结构；`components.img` 只替换其中的 `<img>`。
- 引号输出 `<b>` / `<i>`，覆盖时使用 `components.b` / `components.i`；源码中的 `<b>` / `<i>` 与引号共用同一覆盖点，源码 `<strong>` / `<em>` 仍走各自的标签覆盖点。
- HTML 组件接收安全 props、HAST 元素、可选的 `semantic` 节点与 `origin`。
- `WikitextFragment` 在 Context 内按语义 id 查找准备结果中的 HAST 节点，适合参数值、说明文字和 ref 内容；同文档限制与重复渲染行为见[文档站 view 页面](../../website/docs/zh/api/view.mdx#wikitextfragment)。

### 12.2 实例 id

- 准备阶段为语义 `heading` 与 HTML `h1`–`h6` 生成逻辑标题锚点，规则见 §7.5。视图在 `headingIdStrategy === "instance"` 时追加前缀。
- `idPrefix` 会过滤为 `[A-Za-z0-9_-]` 并截断到 128 字符；清洗后为空或未传入时，回退到由 React `useId` 产生的 `wikitext-{id}-` 前缀。
- 实例映射同时改写标题 `id`、文档内 `#fragment` 链接与 `headers` 属性；不运行插件、resolver 或源码结构识别。
- `mediawiki` 策略保留裸锚点，适合与宿主约定一致的单实例场景；多实例应使用默认 `instance`。

### 12.3 错误边界

- 每个顶层 HAST 块由内部错误边界包裹；一个块失败不影响其他块。
- 错误占位为 `section.wikitext-render-error[role="alert"][data-node-type="…"]`，显示 `labels.renderFailed`、节点类型与原始源码。
- 段落是容器，错误边界报告其首个具体语义节点，便于定位失败来源。
- `resetKey` 随 document 变化，切换文档后清除错误状态。
- `onRenderError(error, { node })` 提供失败节点；转换/插件错误属于准备阶段，不由此边界处理。
- 源码组件 `<Wikitext>` 在解析或准备失败时调用 `onError(error, { stage })`（`parse` / `prepare`），并可渲染 `fallback`；两者都未提供时才把异常抛给宿主。

## 13. 无障碍

- 标题渲染为真实 heading 元素；容器内层级由文档标题级别决定，不保证整页只有一个 h1。
- 表格生成真实 `<caption>`、`<tbody>`、`<th>`；`<th>` 没有显式 `scope` 时补 `scope="col"`，显式值保留。
- 外链有可读文本，新窗口通过 `target`/`rel` 表达。
- 引用编号链接有 `aria-label` 与序号文本；引用区使用 `role="doc-endnotes"`；注释项回链使用 `role="doc-backlink"`；目录使用 `aria-labelledby` 指向目录标题，目录与分类底栏使用 `role="navigation"`，其 `ul` 补 `role="list"`。
- 图片始终提供 `alt`，取值顺序见 §6.3。
- 降级表格、块级禁止 HTML 与重定向横幅带 `role="note"`；行内禁止 HTML 与普通未知节点源码卡片不带 `role`，依赖可读文本。
- 代码块保留可复制文本；`syntaxhighlight` 使用 `<pre><code>`，`pre` 扩展使用 `<pre>` 纯文本。
- 渲染错误使用 `role="alert"`。
- AST 树使用 `role="tree"`/`treeitem`、`aria-expanded`、`aria-selected`，支持方向键与 Home/End。
- 折叠控件是带 `aria-hidden` 的指针辅助元素；键盘通过 treeitem 的左右方向键完成，不额外增加按钮焦点。
- 选中行使用背景色与左侧强调条。
- 调试面板的代码块可聚焦，便于键盘滚动。
- 组件覆盖自行提供的交互属于宿主责任；默认视图与 `/devtools` 的无障碍验收见[开发约定](./development.md#42-consumer-与浏览器验收)。
- 引用上标与回链使用下划线区分，不只依赖颜色。

## 14. 样式

- 库自有 class 使用 `wikitext-` 前缀；为贴近 MediaWiki 1.43，还会输出固定的兼容 class，清单以渲染测试与样式源码为准。
- `styles.css` 与 `devtools.css` 只含各自规则，并 `@import "./tokens.css"`；token 只有一份来源，构建时发布为 `dist/tokens.css`。源码使用原生嵌套，构建时展开为平铺规则，不内联 `@import`。
- token 名称、默认值与基础排版细节以 `tokens.css` 和样式源码为准；宿主可在任意祖先覆盖 token，库不设置全局元素样式，页面字体继承宿主，不承诺像素级外观一致。

## 15. 公开 DOM 与样式承诺

1.x 内承诺以下基础结构；其余子元素、修饰 class 与 MediaWiki 兼容 class 不自动纳入承诺，仍按兼容规则处理有意变更。

- 根容器保持 `div.wikitext-view`。
- 标题按源码级别生成真实 heading 元素，内容包在 `span.mw-headline` 中，锚点写在该 span 上。
- 列表、表格、链接、引用保留本规范定义的基础语义与导航关系。
- 稳定 class 集合：`wikitext-view`、`wikitext-heading`、`wikitext-link`、`wikitext-list`、`wikitext-table`、`wikitext-template`、`wikitext-argument`、`wikitext-file`、`wikitext-gallery`、`wikitext-ref`、`wikitext-references`、`wikitext-toc`、`wikitext-categories`、`wikitext-fragment`。
- 逻辑锚点、实例隔离、引用跳转与 `data-node-id` 的关联语义保持不变；不承诺实例前缀的具体字符串、跨编辑 id 或属性顺序。
- 不承诺默认颜色、尺寸、空白、所有内部包装节点或补格数量永久不变；改变已声明的语义、可访问性与主要样式入口仍按兼容规则处理。
- 危险输入的 DOM 可以随安全修复收紧，不承诺保持原样。

代表性 DOM 由渲染测试与浏览器交互验收；完整 HTML 字符串相等不作为唯一验收方式。
