# 已知问题

以下问题均可在库的公开入口复现。每项列出当前结果、预期依据和修复验收条件。修复后将最小输入纳入相应回归测试，并移除本页条目。已通过站点对照确认的显示与交互问题见[待对齐的 MediaWiki 渲染差异](./mediawiki-differences.md)。设计差异和需要产品决策的事项见[MediaWiki 兼容性路线图](./roadmap.md)。

## Minerva 下完整主题的目录无法展开

在启用脚本的 Minerva 阅读页中，将 `__TOC__\n== H ==` 挂载到 `.mw-parser-output`，加载 `styles.css` 并给视图添加 `wikitext-theme`。目录标题可见，切换复选框后仍看不到条目。390 和 1360 像素宽均可复现，无需启用移动扩展。

未勾选时，皮肤将列表设为 `visibility: hidden` 和 `height: 0`。勾选时皮肤恢复可见性，[库主题](../../src/styles/content.css)却将列表设为 `display: none`。两种状态都无法访问链接。宿主可在[挂载区域内覆盖展开状态](../../website/docs/zh/guide/customization.mdx#在-mediawiki-站点中使用)。

修复时应保留主题样式的低特异性和宿主覆盖能力，避免影响站点原有目录或只使用 `components.css` 的视图。用[皮肤对照方法](./mediawiki-skins.md#复核方法)检查鼠标和空格键能否反复折叠、展开，链接能否跳转至本实例的第二个同名标题。还需复核独立主题和其余四种皮肤。

## 展开编译未完整沿用单次解析预算

[解析选项](../../website/docs/zh/api/parse.mdx)允许单次调用覆盖解析器默认值。编译器将本次生效的预算写入 `snapshot.meta.limits`，但在[解析展开结果和回退到原页面](../../src/expand/compiler.ts)时遗漏了部分选项。以下两种表现均可用空模板表和输入 `{ key: "p", revision: "1", text: "x" }` 复现。

| 条件 | 实际结果 | 验收条件 |
| --- | --- | --- |
| 使用默认解析器，编译时传入 `parseOptions: { maxSemanticNodes: 1 }`，允许回退 | 返回 `fallback`，快照记录上限为 1，语义树却含根、段落、文本共 3 个节点。 | 回退也应遵守本次预算。原文同样超限时，整次调用失败。 |
| 创建解析器时设置 `defaults: { maxSyntaxNodes: 1 }`，编译时设置 `parseOptions: { maxSyntaxNodes: 10 }` 和 `failureMode: "throw"` | 单次直接解析成功，编译却抛出 `FINAL_PARSE_FAILED`。底层错误显示最终解析仍采用上限 1。 | 页面和展开结果均能在上限 10 内解析时，应完成编译。 |

最终语法编译只显式传递了长度预算。回退构建原页面语义树时只传入诊断数组。[解析器工厂](../../src/parser/index.ts)会对省略的预算重新取默认值。回归用例应同时覆盖调高、调低预算和缓存命中，保留[失败处理测试](../../tests/expand/failures.test.ts)中可正常回退的情形。

## 多步映射将删除区间计入覆盖范围

将 `Template:T` 的正文设为 `a<noinclude>x</noinclude>b\r\nc`，编译 `{{T}}`。用 `mapSourceSpan` 将模板原文（`template`）的完整区间映射到有效正文（`effective`），目标文本为 `ab\nc`。

查询返回 `coverage: "complete"` 和空的 `unmapped`。`a` 与 `b` 两个匹配都把原文 `[0, 26)` 标为精确来源，其中包含被删除的内容。

将模板中的 CRLF 换成 LF 后，查询会正确报告部分覆盖。换行归一化增加了一个映射步骤。[映射查询](../../src/ast/sourceGraph/query.ts)在后续步骤中继续沿用第一步的输入范围，未根据保留片段收窄该范围。依赖覆盖率的编辑器可能误选被过滤的正文。

修复后，两种换行下都应得到 `partial`，原文 `[1, 25)` 应保留在 `unmapped`。在[来源图测试](../../tests/expand/sourceGraph.test.ts)中检查 `a`、`b` 分别对应 `[0, 1)`、`[25, 26)`，并保持 CRLF 整段的双向映射。

## 表格补位警告可能指向错误的表格

用[稀疏表格生成器 `sparseTableSource()`](../../tests/helpers/sparseTables.ts)生成默认输入并解析。调用 `prepareWikitext` 时传入 `wikitextPlugins: [() => tree => { tree.children.reverse() }]`，使语义工作树中的表格逆序，再检查第一条 `TABLE_FILLER_BUDGET_EXCEEDED`。

渲染快照中的第一张表格来自原文末尾，首条警告却指向原文中的第一张表格。按警告定位会选中无关内容。

[工作树校验](../../src/hast/workingAst.ts)在重排后重新分配节点编号。[补位降级](../../src/hast/fillerFallback.ts)用新编号查询原解析树，并优先使用查到的旧来源。同一编号在两棵树中指向不同的表格。

验收时按实际处理顺序核对每条警告的 `location` 与对应表格的 `origin`。插入无来源的表格时也不得借用其他节点的位置。保留[快照测试](../../tests/pipeline/snapshot.test.ts)对补位数量、真实内容和往返恢复的断言。

## 控制字符后的正文丢失

分别解析 JavaScript 字符串 `"a\u0000b"` 和 `"a\u007fb"`，开启 `retainSyntax`。上游文本 token 的内容是 `ab`，语法区间却为 `[0, 2)`。该区间在活动文本中覆盖 `a` 和控制字符，语义正文丢失末尾的 `b`，没有相应诊断。

[语法区间构建器](../../src/parse/buildSyntax.ts)依据 token 文本定位。[来源图](../../src/ast/sourceGraph/graph.ts)记录了换行归一化，未记录上游对 NUL 和 DEL 的删除。该问题同时影响正文和选区，单纯调整显示文本不能恢复正确来源。

修复涉及页面、模板与最终展开文本的归一化策略。若接受这类输入，需要保留正常字符并说明删除位置如何映射。若改为拒绝输入，需要先确定公共错误约定。验收应覆盖两个字符、相邻换行、后续链接和快照往返，至少保证不会静默丢失普通正文。
