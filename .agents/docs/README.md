# 开发文档

首次参与开发，请先按[贡献指南](../../CONTRIBUTING.md)运行项目，再阅读[架构与职责](./architecture.md)。公共接口、默认值和使用示例见[文档站 API 参考](../../website/docs/zh/api/index.mdx)。

排查渲染问题时，沿处理顺序对照语法树、语义树、HTML 树和实际 DOM，找出最早出现偏差的阶段。若使用了模板展开，先核对展开后的正文。

## 按任务查阅

| 维护任务 | 阅读入口 | 验证依据 |
| --- | --- | --- |
| 确定新功能所属阶段，调整入口依赖 | [架构与职责](./architecture.md) | [模块依赖检查](../../tests/parser/static.test.ts) |
| 排查源码选区偏移、节点错配或缓存恢复失败 | [快照与源码定位](./snapshots.md) | [来源映射用例](../../tests/expand/sourceGraph.test.ts) |
| 接入站点配置、修正语法区间或升级上游解析器 | [解析器接入](./parser-integration.md) | [语法区间对照](../../tests/oracle/range.test.ts) |
| 修改模板求值、来源版本、缓存或取消行为 | [模板展开](./expansion.md) | [编译器用例](../../tests/expand/compiler.test.ts) |
| 新增语义节点，修正段落、列表、HTML 配对或表格结构 | [语义归一化](./semantics.md) | [MediaWiki 渲染对照](../../tests/fixtures/mediawiki/README.md) |
| 修改插件、链接、图片、导航、组件或样式 | [渲染与视图](./rendering.md) | [准备管线](../../tests/pipeline/)与[渲染用例](../../tests/render/) |
| 区分正文与皮肤差异，排查嵌入站点后的目录和表格问题 | [MediaWiki 皮肤与正文兼容性](./mediawiki-skins.md) | [站点预览小工具](../../tests/consumer/mediawiki-preview/README.md) |
| 排查预览显示旧页面、Worker 消息错配或选中状态丢失 | [预览与验收台](./preview.md) | [预览调度用例](../../tests/preview/) |
| 复现已确认的站点渲染偏差，查找修复验收条件 | [待对齐的 MediaWiki 渲染差异](./mediawiki-differences.md) | [站点录制环境](../../tests/fixtures/mediawiki/README.md)与文中的对照输入 |
| 判断与站点的差异是否需要修正 | [MediaWiki 兼容性路线图](./roadmap.md) | [语法支持矩阵](../../website/docs/zh/guide/syntax-support.mdx) |
| 选择测试、复核无障碍表现或解释性能变化 | [验证方法](./verification.md) | [提交前检查](../../CONTRIBUTING.md#提交前检查) |
| 调整包入口、兼容范围或发布版本 | [构建与发布](./release.md) | [产物消费测试](../../tests/consumer/) |
| 排查主题冲突、解析预算、来源映射、诊断定位和正文丢失 | [已知问题](./known-issues.md) | 各条目中的最小输入和预期结果 |

## 文档与实现不一致时

1. 固定源码、页面名、站点配置和相关选项。使用公开入口复现，保留最早出现差异的语法区间、树结构或渲染结果。
2. 对照公开约定、设计目的和独立证据。解析器的区间对照可以说明 token 的位置，站点录制可以说明特定环境下的显示行为。二者都无法单独决定库的安全策略或宿主职责。
3. 说明有误时修订相应页面。已确认应对齐的站点行为记入[渲染差异](./mediawiki-differences.md)，其他实现偏差记入[已知问题](./known-issues.md)。写明复现条件、影响、依据和验收方法。涉及公共约定取舍的事项，在[兼容性路线图](./roadmap.md)列出待决定的问题及影响范围。
4. 修复后以回归用例保留证据，移除失效的问题条目。仍需维护的设计理由写在约束生效的章节，版本履历由提交和发布说明保存。

## 信息归属

[贡献指南](../../CONTRIBUTING.md)列出本地命令和提交条件。本目录说明跨模块约束、常见误判和验收依据。具体字段、算法分支与固定数值直接链接到定义或测试。使用者能观察到的行为变化应同步更新[中文站](../../website/docs/zh/)和[英文站](../../website/docs/en/)。
