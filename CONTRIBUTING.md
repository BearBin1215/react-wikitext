# 贡献指南

本项目用 React 渲染 wikitext。库产物由 tsdown 构建到 `dist/` 并发布到 npm；`playground/` 是内部验收台，只用于开发验证，不构建、不部署、不进入 npm 包。

## 环境

推荐使用 Node 24 与 `package.json` 固定的 pnpm 版本。工具链的 Node 版本下限由各开发依赖决定，升级依赖前先确认这些要求；库的 Node 支持范围见 `package.json` 的 `engines`（当前 `^22.13 || >=24.11`，与上游解析器一致）。

```bash
pnpm install
```

## 快速开始

| 命令 | 用途 |
| --- | --- |
| `pnpm play` | 以 `src/` 启动 playground |
| `pnpm test` | 运行 Vitest 全量测试 |
| `pnpm test:fast` | 日常运行，跳过标记为 `slow` 的大规模预算测试 |
| `pnpm build` | 构建库产物到 `dist/` |
| `pnpm docs:dev` | 本地预览 Rspress 文档站 |
| `pnpm release` | 交互式递增版本、生成发布说明、提交、打 tag、推送并创建 GitHub Release |

全部命令列在 `package.json` 的 `scripts` 里。构建参数、测试分工、CI 步骤与发布流程以配置文件为准；配置文件无法表达的验收与合规约定见[开发约定](.agents/docs/development.md)。

提交前与 CI 使用全量 `pnpm test`。修改解析规模限制、表格填充或渲染预算时应运行全量测试；也可用 `pnpm test --tagsFilter slow` 单独运行耗时用例。

`pnpm release` 由 release-it 根据版本区间内的 Conventional Commits 自动生成发布说明，包含提交中的 `BREAKING CHANGE`；无需在工程中维护发布文案。创建 GitHub Release 需要设置 `GH_TOKEN`；推送版本 tag 后由 CI 发布 npm 包。

发布前按实际兼容性选择版本增量：收窄 Node 或 React 支持范围也属于破坏性变更，0.x 期间应发布新的次版本。依赖升级即使记录为 `chore(deps)`，也不能只采用提交类型推导出的版本；必要时显式执行 `pnpm release minor` 或指定版本号。面向使用者的升级要求写入中英文文档站的[状态与兼容性](website/docs/zh/project/status.mdx)。

发布前可用 `pnpm release <version> --dry-run` 预览。

## 样式

库样式源码在 `src/styles/`，使用原生 CSS 嵌套，构建时由 lightningcss 打包依赖并展开为平铺规则。`content.css`、`components.css` 分别维护正文主题和专有界面；`view.css` 组合二者并发布为完整主题。只使用标准嵌套（`&`、后代/子代、规则内 `@media`），不要使用 Sass 的 `&--` / `&__` 拼接；playground 与文档示例会让浏览器直接解析源码。模块顺序与规则内声明顺序见[开发约定](.agents/docs/development.md)。

## 文档

- 面向用户的文档站在 `website/`，线上地址 <https://react-wikitext.pages.dev>。中英文内容分别在 `website/docs/zh/` 与 `website/docs/en/`，新增页面时两边一起写。改动后运行 `pnpm docs:build`。
- 内部设计与开发文档在 `.agents/docs/`，入口见[文档索引](.agents/docs/README.md)。公共接口以[文档站 API 参考](website/docs/zh/api/index.mdx)为准，实际行为以 `src/` 与 `tests/` 为准。

## 提交前检查

- `pnpm format:check`、`pnpm lint`、`pnpm typecheck` 通过。
- `pnpm test` 通过。
- 改动 playground 时运行 `pnpm test:e2e`。
- 改动 `website/` 时运行 `pnpm docs:build`，确认页面与链接可构建。
- 改动构建、导出或依赖时运行 `pnpm test:consumer` 和 `pnpm build`，检查 dist 入口、类型、CSS 与子路径隔离。
- 改动渲染产物或样式时运行 `pnpm test:consumer:browser`；无障碍相关改动运行 `pnpm test:a11y`；表格布局或预算相关改动运行 `pnpm test:budget`。
- 性能相关改动运行 `pnpm bench`，确认 `test-results/bench/report.json` 与 `summary.md` 有效并记录同环境对比。
- 改动解析定位、归一化或渲染时，本地有 MediaWiki 导出或语料库则运行 `pnpm corpus:extract`（`--dump` 或 `--db`）与 `pnpm corpus:verify`，约定见[开发约定](.agents/docs/development.md#41-oracle-与样本)。
- 文档与行为同步；未完成事项只登记在[路线图](.agents/docs/roadmap.md)。
