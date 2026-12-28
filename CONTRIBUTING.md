# 贡献指南

React Wikitext 是将 wikitext 渲染为 React 内容的组件库。首次修改项目时，可从[开发文档索引](.agents/docs/README.md)按任务查找实现入口与回归依据。公共接口见[文档站 API 参考](website/docs/zh/api/index.mdx)。

## 运行项目

在仓库根目录使用[项目指定的 Node 版本](.nvmrc)和 [package.json](package.json) 中 `packageManager` 指定的 pnpm。库的运行时范围由 `engines` 与 `peerDependencies` 声明，开发工具还需满足各自的环境要求。

```sh
pnpm install
pnpm play
```

`pnpm play` 启动内部验收台并加载库源码。需要核对打包差异时，使用 `pnpm play:dist` 构建库并从 `dist/` 加载。

日常开发可用 `pnpm test:fast` 跳过耗时的规模测试，或用 `pnpm test tests/render` 验证单个目录。首次运行浏览器测试前，使用 `pnpm exec playwright install chromium` 安装所需浏览器。

## 准备改动

修复行为差异时，保留最小源码、页面名、相关配置、预期和实际输出。按[验证方法](.agents/docs/verification.md)定位最早出现差异的阶段，并为该阶段和最终结果补充回归用例。

公开接口的改动须检查[导出及类型兼容性](.agents/docs/release.md)。使用者可见的行为变化同步更新[中文站](website/docs/zh/)和[英文站](website/docs/en/)，可用 `pnpm docs:dev` 预览。跨模块的实现约束写入[开发文档](.agents/docs/README.md)。

## 提交前检查

执行以下基础检查。全量测试包含语法区间和 MediaWiki 渲染的离线对照，以及 `slow` 标记的规模用例。

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
```

按改动范围追加下列验证。`pnpm test:consumer:browser` 包含 `pnpm test:consumer`。`pnpm test:package` 在仓外安装 npm 归档，覆盖消费测试、无障碍检查和表格预算。已覆盖的检查无需重复执行。

| 改动范围 | 追加命令 | 核对结果 |
| --- | --- | --- |
| 文档站或站点示例 | `pnpm docs:build` | 双语页面、示例和站内链接构建成功。 |
| 验收台、编辑交互或调度 | `pnpm test:e2e` | 开发态浏览器流程正常。 |
| 构建、导出、类型或依赖 | `pnpm test:package` | 验证 ESM、CJS、声明、CSS 与[入口隔离](.agents/docs/verification.md#入口隔离与归档验收)。 |
| 渲染产物、样式、解析器加载或 Worker | `pnpm test:consumer:browser` | Vite 与 webpack 生产宿主能执行相关路径。 |
| 主题、导航、键盘交互或无障碍语义 | `pnpm test:a11y` | 核对明暗主题、焦点、引用回链及[需人工复核的项目](.agents/docs/verification.md#浏览器验证)。 |
| 表格布局或渲染预算 | `pnpm test:budget` | 真实单元格保留，宽表在预期容器内滚动。 |
| 性能 | `pnpm bench` | 报告完整，附相同环境下的前后对比。 |

如需评估改动对使用者加载量的影响，可在本地[测量入口体积](.agents/docs/verification.md#按需测量入口体积)。

提交说明采用 Conventional Commits。影响升级的变化请注明 `BREAKING CHANGE` 并说明迁移方法。引入第三方代码或资源时，同步核对 [NOTICE](NOTICE) 与 [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES)。版本选择、打包检查与发布步骤见[构建与发布](.agents/docs/release.md)。
