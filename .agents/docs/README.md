# 开发文档

首次参与开发，请先按[贡献指南](../../CONTRIBUTING.md)运行项目，再阅读[架构与职责](./architecture.md)。[项目路线图](./roadmap.md)按依赖顺序列出后续工作、待定契约与验收条件。公共接口、默认值和使用示例见[文档站 API 参考](../../website/docs/zh/api/index.mdx)。

## 按任务查阅

| 维护任务 | 阅读入口 | 验证依据 |
| --- | --- | --- |
| 确定新功能所属阶段，调整入口依赖 | [架构与职责](./architecture.md) | [模块依赖检查](../../tests/api/boundaries.test.ts) |
| 排查源码选区偏移、节点错配或缓存恢复失败 | [快照与源码定位](./snapshots.md) | [来源映射用例](../../tests/expand/sourceGraph.test.ts) |
| 接入站点配置、调整语法识别或修正源码区间 | [解析器接入](./parser-integration.md) | [语法区间对照](../../tests/oracle/range.test.ts) |
| 调整嵌套定界符、实参切分或无效标记恢复 | [预处理与正文配对](./parser-integration.md#预处理与正文配对) | [调用识别](../../tests/parser/calls.test.ts)与[正文扫描](../../tests/parser/native.test.ts) |
| 修改模板求值、来源版本、缓存或取消行为 | [模板展开](./expansion.md) | [编译器用例](../../tests/expand/compiler.test.ts) |
| 新增语义节点，修正段落、列表、HTML 配对或表格结构 | [语义归一化](./semantics.md) | [MediaWiki 渲染对照](../../tests/fixtures/mediawiki/README.md) |
| 修改插件、链接、图片、导航或组件 | [渲染与视图](./rendering.md) | [准备管线](../../tests/pipeline/)与[渲染用例](../../tests/render/) |
| 调整正文主题、专有界面或调试面板样式 | [样式归属](./rendering.md#样式归属) | [无障碍与键盘操作](../../tests/consumer/browser/a11y.spec.ts) |
| 区分正文与皮肤差异，排查嵌入站点后的目录和表格问题 | [MediaWiki 皮肤与正文兼容性](./mediawiki-skins.md) | [站点预览小工具](../../tests/consumer/mediawiki-preview/README.md) |
| 排查预览显示旧页面、Worker 消息错配或选中状态丢失 | [预览与验收台](./preview.md) | [预览调度用例](../../tests/preview/) |
| 复现已确认的站点渲染偏差，查找修复验收条件 | [MediaWiki 兼容范围与已知差异](./mediawiki-differences.md) | [站点录制环境](../../tests/fixtures/mediawiki/README.md)与文中的对照输入 |
| 判断与站点的差异是否需要修正 | [MediaWiki 兼容范围](./mediawiki-differences.md#mediawiki-兼容范围) | [语法支持矩阵](../../website/docs/zh/guide/syntax-support.mdx)中的默认输出 |
| 选择对照依据、复现异常或分析性能 | [验证方法](./verification.md) | [提交前检查](../../CONTRIBUTING.md#提交前检查)与[按需测量入口体积](./verification.md#按需测量入口体积) |
| 调整包入口、兼容范围或发布版本 | [构建与发布](./release.md) | [产物消费测试](../../tests/consumer/) |

## 维护文档

- 涉及实现约束时，在对应专题说明适用条件和判断依据。字段、算法分支和具体限值直接链接到定义或测试，版本履历由提交和发布说明保存。
- 文档与实现不一致时，按[验证方法](./verification.md#选择对照依据)复现并核对公开约定。说明有误时修订原页。已确认且待修正的站点行为记入[渲染差异](./mediawiki-differences.md)，写明复现条件、影响和验收方法。修复后以回归用例保留证据，移除对应条目。
- 涉及公共约定取舍的事项，在[项目路线图](./roadmap.md)列出待决定的问题及影响范围。使用者可见的变化按[贡献指南](../../CONTRIBUTING.md#准备改动)同步双语文档。
