# 贡献指南

React Wikitext 是将 wikitext 渲染为 React 内容的组件库。首次修改项目时，可从[开发文档索引](.agents/docs/README.md)按任务查找实现入口与回归依据。公共接口见[文档站 API 参考](website/docs/zh/api/index.mdx)。

## 运行项目

在仓库根目录使用[项目指定的 Node 版本](.nvmrc)和 [package.json](package.json) 中 `packageManager` 指定的 pnpm。库的运行时范围由 `engines` 与 `peerDependencies` 声明，开发工具还需满足各自的环境要求。

```sh
pnpm install
pnpm play
```

`pnpm play` 启动内部验收台并加载库源码。需要核对打包差异时，使用 `pnpm play:dist` 构建库并从 `dist/` 加载。验收台本身不构建、不部署，也不随 npm 包发布。

日常开发可用 `pnpm test:fast` 跳过耗时的规模测试，或用 `pnpm test tests/render` 验证单个目录。首次运行浏览器测试前，使用 `pnpm exec playwright install chromium` 安装所需浏览器。

## 准备改动

- **修复行为差异**时，保留最小源码、页面名、相关配置、预期和实际输出。先判断最早出现差异的阶段，再选择[验证方法](.agents/docs/verification.md)。无法在本次修改中解决的已确认实现偏差记录在[已知问题](.agents/docs/known-issues.md)。
- **调整公开接口**时，检查[导出及类型兼容性](.agents/docs/release.md)并更新使用示例。修改显示结构时还需检查快照恢复、键盘操作和服务端渲染。
- **修改主题**时，按[样式归属](.agents/docs/rendering.md#样式归属)选择正文、专有界面或调试面板样式。宿主仅启用专有界面时应保留正文排版。
- **更新文档**时，将维护约束写入开发文档。使用者可见的行为变化同步写入[中文站](website/docs/zh/)和[英文站](website/docs/en/)。可用 `pnpm docs:dev` 预览站点。

## 提交前检查

执行以下基础检查。全量测试包含上游解析器和 MediaWiki 的离线对照，以及 `slow` 标记的规模用例。

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
```

按改动范围追加下列验证。`pnpm test:consumer:browser` 会先运行 `pnpm test:consumer`，后者包含 `pnpm build`。涉及多个范围时，已包含的命令无需重复执行。

| 改动范围 | 追加命令 | 核对结果 |
| --- | --- | --- |
| 文档站或站点示例 | `pnpm docs:build` | 双语页面、示例和站内链接构建成功。 |
| 验收台、编辑交互或调度 | `pnpm test:e2e` | 开发态浏览器流程正常。 |
| 构建、导出、类型或依赖 | `pnpm test:consumer` | ESM、CJS、声明、CSS 和入口隔离符合预期。 |
| 渲染产物、样式、解析器加载或 Worker | `pnpm test:consumer:browser` | Vite 与 webpack 生产宿主能执行相关路径。 |
| 无障碍与交互 | `pnpm test:a11y` | 键盘、焦点和自动检查通过；人工屏幕阅读器抽查按[检查说明](tests/consumer/a11y/README.md)进行。 |
| 表格布局或渲染预算 | `pnpm test:budget` | 真实单元格保留，宽表在预期容器内滚动。 |
| 性能 | `pnpm bench` | 报告完整，附相同环境下的前后对比。 |

提交说明采用 Conventional Commits。影响升级的变化请注明 `BREAKING CHANGE` 并说明迁移方法。引入第三方代码或资源时，同步核对 [NOTICE](NOTICE) 与 [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES)。版本选择、打包检查与发布步骤见[构建与发布](.agents/docs/release.md)。
