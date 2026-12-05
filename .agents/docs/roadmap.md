# 路线图

文档类型：规划（Informative）

用途：记录尚未实现、未验证或仍待决策的事项，以及不会随开发推进消失的稳定限制；细节见对应文档。

## 1. 无障碍人工验收

- 自动检查覆盖默认视图与调试面板，包含 axe（WCAG 2.1 A/AA）与键盘用例；执行约定见[开发约定 §4.2](./development.md#42-consumer-与浏览器验收)。
- **WCAG 2.2 目标尺寸**：当前基线仍是 WCAG 2.1 A/AA；调试树行与 `+`/`−` 折叠控件约 16.8px，不满足 2.5.8 的 24×24。迁移到 2.2 AA 时统一提高行高、折叠控件与缩进列宽度，并把 axe 规则集扩展到 WCAG 2.2；选中状态使用左侧强调条（1.4.11），不受该迁移影响。
- **屏幕阅读器抽查**：仍未执行。需要在同一宿主中记录工具、步骤与实际结果，重点核对引用结构、目录跳转和回链的可读名称；未记录前不能把默认视图无障碍验收写成全部通过。

## 2. 稳定限制

以下条目描述当前限制，来自 parser 能力或项目边界，细节见对应文档。

| 限制 | 说明 | 详见 |
| --- | --- | --- |
| parser 精确锁定单一版本 | 不提供兼容区间，不支持多版本并存；升级即整体替换 | [解析器接入](./parser-integration.md#8-版本升级清单) |
| 浏览器包能力受限 | 无原生 range；`lint()`、`toHtml()`、`json()`、`querySelectorAll()` 不在支持面内；range 由适配器重建 | [解析器接入](./parser-integration.md#1-运行时事实) |
| 扁平 HTML token | HTML 以开/闭 token 表示；表格存在隐式表头行与 caption 特殊单元格 | [解析器接入](./parser-integration.md#42-关键-token-事实) |
| 一个 text token 跨多个段落 | 段落只能在语义层拆分 | [解析器接入](./parser-integration.md#42-关键-token-事实) |
| wikitext 嵌套表格不支持 | 整表降级为源码卡片；HTML `<table>` 嵌套可渲染 | [渲染规范](./rendering-spec.md#9-表格细节) |
| 100 KB 密集文本同步解析阻塞 | 需降低上限或放入 Worker | [总体架构](./architecture.md#8-性能与规模) |
| 同步准备不接受异步插件 | 需要异步时使用 `prepareWikitextAsync` | [文档站 prepare 页面](../../website/docs/zh/api/prepare.mdx) |
| 固定 HAST 预算 | prepare 与 restore 共用 50,000 节点 / 1,000 深度；语义表格超限时省略行末尾空补位格，HTML 表格的补位格不省略，仍可能整页失败 | [设计决策](./decisions.md#18-补位格预算降级) |
| 默认管线只占位 | 模板、解析器函数、文件与 Lua 不执行；`/expand` 编译器只执行已支持的纯 wikitext 子集 | [渲染规范](./rendering-spec.md#71-模板) |
| 无站点级链接与语言能力 | 不解析 interwiki 映射、语言链接或 `-{…}-` 语言转换；由宿主通过 resolver 或预处理处理 | [渲染规范](./rendering-spec.md#4-行内语义归一化) |
| 模板来源版本固定 | 一次编译固定使用一个 provider 快照；同一快照对同一标题必须返回稳定内容，内容变化必须更换 `revision` | [文档站 expand 页面](../../website/docs/zh/api/expand.mdx) |
| 引用与目录能力有限 | 命名引用按 `(group, name)` 复用同一条目；引用区按分组聚合，`<references/>` 决定对应分组的位置；引用内容不执行模板、Lua 或站点数据；目录不做滚动联动 | [引用](./rendering-spec.md#74-引用)、[目录](./rendering-spec.md#75-目录) |
| 不提供编辑器 SDK | CodeMirror 只在 playground 使用；Worker 由宿主创建，库只提供 `/worker` 协议 | [设计决策](./decisions.md#12-渲染范围与非目标) |
| 不提供大文档虚拟列表 | 依赖解析/准备预算、宿主 Worker 与减少装饰/占位 DOM | [设计决策](./decisions.md#12-渲染范围与非目标) |
| playground 不交付 | 只用于内部验证，不构建、不部署、不发布 | [总体架构](./architecture.md#9-运行时与交付边界) |
| 来源图是唯一坐标来源 | 快照内所有位置都是带 `sourceId` 的 span；跨 CRLF、模板展开与插件改写用 `mapSourceSpan` 映射，不要直接对原文 `slice` | [总体架构](./architecture.md#5-数据模型与源码映射) |
| 公共调度不做硬中断 | `/preview` 提供防抖、请求身份、旧结果保留与取消；同步 parser 不能被抢占，需要硬中断时宿主终止 Worker 并重建实例 | [总体架构](./architecture.md#8-性能与规模) |
| 渲染输入跨快照与视图 | 服务端与客户端必须使用同一份渲染输入才能保证 hydration 一致 | [设计决策](./decisions.md#19-公共-api-收敛2026-11-审阅) |

### 2.1 空行与段落规则的已知偏差

主体行为已对齐 MediaWiki 的块级段落规则（`BlockLevelPass`，见[渲染规范](./rendering-spec.md#31-段落与文本)、[列表](./rendering-spec.md#33-列表)），以下差异暂不处理：

- **HTML 块容器内容与首末行**：`div`、`center`、HTML 源 `td` 等非 `blockquote` 容器中，MediaWiki 的段落边界取决于开闭标签行：只有严格位于开标签行与闭合标签行之间的文字行会包 `<p>`（`<div>\na\nb\n</div>` 为 `<p>a b</p>`；`<div>a\n\nb\n</div>` 只有 `b` 包段落），开标签行与闭合标签行上的文字不包段落。本库对纯文本容器整体按行内输出（两个例子都输出 `<div>a b</div>`，`<td>` 同理）；容器含块级结构，或 `div`/`center` 含行首空格预格式化行时改按块级分段，空行两侧文字包 `<p>`（`<div>a\n\n<div>c</div>\n\nb</div>` 的 `a`、`b`），MediaWiki 因位于首/末行不包，因此可能多出段落。
- **blockquote 段落**：MediaWiki 会给开/闭标签行上的文字也包进段落（与 `div` 相反）；本库始终按块级分段，段数在部分开闭标签行组合下与 MediaWiki 不同（`<blockquote>a\n\nb</blockquote>` MediaWiki 为一段，本库为两段）。
- **预格式化与列表的行结构**：判定按源码物理行进行；跨行注释或跨行模板若改变预处理后的行首字符，可能漏判或多判（缩进预格式化与列表行都受影响），不做特殊处理。HTML 源 `<td>`/`<th>` 内的缩进预格式化暂不支持，按普通文本渲染。
- **自动闭合**：未闭合的块级 HTML 在空行处自动闭合；MediaWiki 在闭合标签出现前保持块模式。
- **EOF 尾行**：虚拟空行只补充给文档根；子容器末尾的空行按普通空行处理，可能与 MediaWiki 相差一个 `<br>`。文件末尾没有换行符的纯空白预格式化行仍计一个空行。
- **行尾空白**：空行中的空格与制表符不保留在 `<br>` 之后；浏览器渲染视觉等价。

## 3. 与 MediaWiki 的其他已知渲染差异

以下差异主要依据本地 MediaWiki 1.43 实测，按影响范围分组。

### 3.1 链接、标题与目录

- **linkTrail**：`]]` 之后的文字独立输出；MediaWiki 会按内容语言把尾随字母并入锚文本（英文为 `[a-z]+`）。
- **链接 title 的命名空间规范化**：本库按通用规则折叠下划线与空白、去掉前导冒号并大写首字母；MediaWiki 还会按站点配置把命名空间别名换成规范名，并对命名空间后的首字母大写（`[[help:foo]]` 的 title 是 `Help:Foo`，本库为 `Help:foo`）。分类目标由解析器提前规范化，分类底栏不受影响；文件 `link=` 的目标没有这层规范化，同样只按通用规则处理。
- **pipe trick**：本库在渲染期展开空标签，MediaWiki 在保存时改写 wikitext 源码。`[[A (b)|]]` 和 `[[A|]]` 的显示与 MediaWiki 保存后的结果一致；`[[|x]]` 也显示 `x`，但目标保持为空，MediaWiki 保存后会生成以 `x` 为目标的链接。
- **标题锚点**：本库统一生成 `.HH` 转义锚点，没有 MediaWiki 的 html5 主锚点与 legacy 备用锚点对；含标点或符号的标题（如 `A & B`）主 id 与目录 `href` 不同。源码 HTML 标题的 `id` 按清洗策略丢弃。
- **目录文本**：取标题纯文本，不复制引用上标等行内结构；MediaWiki 会保留部分结构。

### 3.2 HTML、表格与属性

- **HTML 结构**：不执行隐式闭合、错位标签修复（adoption agency）和 `<tbody>` 插入；`<p>a<p>b`、`<li>a<li>b`、`<tr><td>a<td>b`、`<b><i>x</b>y</i>` 等结构的输出与 MediaWiki 的 HTML 整理结果不同。块级 HTML 配对遇到标题、列表、表格、水平线等停止标签时提前结束，其后的闭合标签成为未知节点（`<div>\n== h ==\n</div>` 的 `</div>`）；MediaWiki 会把这些结构保留在容器内。
- **预处理标签**：MediaWiki 页面视图显示 `<noinclude>` 内容、隐藏 `<includeonly>` 内容，并剥掉 `<onlyinclude>` 标签后保留内容；本库把这些标签都作为 unknown 源码卡片。`/expand` 只在模板嵌入模式处理它们。
- **表格细节**：源码 HTML 表格也按逻辑网格校正 `rowspan`/`colspan` 并补位，单行表中的 `rowspan=2` 会变成 1；HTML 表格不补 `<tbody>`；只有 caption 的表格不生成 MediaWiki 的空占位行；`;; a : b` 的定义列表层级不同。

### 3.3 文件与引用

- **文件 alt**：本库总会用说明文字或文件名补 `alt`；MediaWiki 在未写 `alt=` 时通常不输出 `alt`。
- **引用位置**：引用区按分组聚合，位置与定义顺序无关；同组多个 `<references/>` 只生成一个列表。MediaWiki 按位置增量渲染。
- **Cite 错误**：未定义引用、同名不同内容、嵌套 `<ref>` 与非法 `<references>` 参数都不输出可见错误消息，只按已登记的引用渲染。
- **空分组占位**：分组尚无引用时，行内的 `<references/>` 在 MediaWiki 中不产生输出也不分段（`abc<references/>def` 合并为一段），本库仍按标签位置结束段落（拆成两段）；有引用的分组两侧都在占位处按块级截断，行为一致。

### 3.4 能力边界与有意差异

- **站点链接与语言**：interwiki、语言链接和 `-{…}-` 语言转换不实现，见上方稳定限制表；默认 parser 配置识别多语言命名空间别名（例如英文页面里的 `分类:X` 会被当作分类），可用站点配置覆盖。
- **扩展标签 DOM**：`gallery`、`math`、`syntaxhighlight` 等按本库结构或占位输出，与对应扩展的 MediaWiki DOM 不同；不承诺逐节点兼容。
- **有意保留的差异**（细节见[渲染规范](./rendering-spec.md)）：外链协议仅 http/https/mailto、协议相对链接补 `https:`、无 resolver 的内部链接不是红链、magic links 始终输出纯文本、分类底栏由库生成、回链使用 `^`、表格补位格与 `th[scope="col"]`。

## 4. API 审阅留下的方向

以下事项在 2026-11 审阅中被认为方向合理，但涉及产品边界或迁移面过大，暂未实施：

- **入口网格**：按「是否加载解析器 × 是否加载 React」继续收敛，不新增 `/core` 或 `/server`；入口清单见[文档站 API 参考](../../website/docs/zh/api/index.mdx)。
- **`labels` 出快照**：改为 HAST 只记录文案键，视图在渲染期按文案键查本地文案表；需要同时解决服务端与客户端的文案一致性。
- **默认异步 `<Wikitext>`**：`source` 接受 `Promise<string>` 需要 React 19 的 `use()` 与 Suspense 路径，当前 React 下限仍是 18.2。
- **导出清单生成**：由同一份测试夹具生成文档站 API 页的导出清单，当前仍由 `tests/api/exports.test.ts` 手工固定主要运行时导出。

## 5. 调试组件改进

- **AST 搜索性能**：每次输入扫描整棵树，超大文档可能出现输入延迟。可评估防抖或增量匹配；虚拟列表仍按稳定限制中的“不提供大文档虚拟列表”处理。

