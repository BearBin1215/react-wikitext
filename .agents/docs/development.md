# 开发约定

文档类型：实施约定（Normative）

适用范围：配置文件无法表达的开发、验收与合规约定。

命令、构建参数、CI 步骤与发布流程以配置文件为准：

- 命令、运行时范围与包入口：`package.json` 的 `scripts`、`engines`、`exports`、`files`、`packageManager`
- 构建与开发服务器：`tsdown.config.ts`、`vite.config.ts`、`vitest.config.ts`
- 流水线与发布：`.github/workflows/ci.yml`、`.github/workflows/publish.yml`、`.release-it.ts`
- 静态检查：`.oxlintrc.json`、`.oxfmtrc.json`、`tsconfig.json`、`tsconfig.build.json`、`tsconfig.react18.json`
- 验收实现：`tests/`、`playwright.config.ts`、`playwright.consumer.config.ts`、`vitest.bench.config.ts`

本文只写这些文件里查不到的内容：改动时要遵守什么、报告怎么解读、验收结果如何判定。系统边界与模块依赖见[总体架构](./architecture.md)，parser 加载细节见[解析器接入](./parser-integration.md)，提交前清单见 [CONTRIBUTING](../../CONTRIBUTING.md)。

## 1. 环境与依赖

- CI 与发布使用 Node 24；本地最低版本以 `package.json` 的 `engines` 为准。工具链的 Node 版本下限由各开发依赖的 `engines` 决定，升级前逐项确认。
- `pnpm-workspace.yaml` 的 `minimumReleaseAge` 会阻止安装发布不满一天的版本。升级工具链需要等待这段时间，紧急情况才临时加入排除项。
- 构建会回写 `package.json` 的 `exports` 与 `inlinedDependencies`，这两个字段不要手工维护。`inlinedDependencies` 随实际解析结果浮动，允许与仓库里的值不一致：发布时 `prepublishOnly` 会重新构建并写入准确的版本。

## 2. 构建与 playground

构建完成后按以下结果检查产物，检查范围与 `tests/consumer/` 保持一致：

- 各入口的 ESM/CJS、类型声明与 sourcemap 齐全，`styles.css`、`components.css`、`tokens.css` 与 `devtools.css` 随包发布。
- CSS 由 lightningcss 打包依赖并展开为平铺规则，产物中不残留嵌套语法或相对 CSS 导入；`styles.css` 与 `components.css` 自带 tokens，devtools 保留自身变量定义。
- React 与 `wikiparser-node` 保持外部导入；ESM-only 的工具已打包进 CJS 产物，产物里不出现 `require("node:*")`。
- 子路径隔离成立：只渲染的入口不加载 parser，只解析的入口不加载 React；`/devtools` 只加载 React 与 `/ast`，不进入根入口或 `/view`。
- 产物不含测试文件、原始源码目录或 `.test.` 文件。

playground 的约束：

- 只通过 package 公共入口消费库，`tests/playground/` 的静态导入测试检查这条边界。
- 解析与可选模板展开在 Web Worker 中执行；首次解析立即执行，后续输入防抖并丢弃过期结果；Worker 不可用时回退主线程。
- 语义树与语法树面板可以随时切换，因此解析始终开启 `retainSyntax`。
- AST 调试面板直接使用公开的 `/devtools`，playground 不维护私有副本。
- playground 不构建、不部署、不进入 npm 包。

## 3. 代码与样式

- 正文主题样式全部限定在显式启用的 `.wikitext-theme` 容器内，可使用语义标签与受控的 MediaWiki 兼容 class；库专有界面样式由 `.wikitext-theme` 与 `.wikitext-ui` 共用，专有标记保留 `.wikitext-*`。正文、专有界面与默认 token 选择器使用 `:where()` 控制优先级；层叠层由消费方通过 `@import … layer(...)` 选择启用，发布入口默认不预先加入命名层。devtools 独立定义自身样式。playground 的布局样式只定义 `.pg-*`，可以在布局选择器中引用库类，但不重定义库样式。
- 样式源码使用原生 CSS 嵌套；只使用标准相对选择器（`&`、后代/子代、规则内 `@media`），不使用 Sass 的 `&--` / `&__` 拼接，因为 playground 与文档示例会让浏览器直接解析源码。
- CSS 发布与层叠方式见[设计决策 §22](./decisions.md#22-正文与专有界面样式共用低特异性规则2026-12)；不要手工维护构建产物。
- 样式按渲染模块组织，`content.css` 按基础正文、MediaWiki 媒体、引用、目录与分类排列；`components.css` 按结构辅助、模板、占位与画廊、源码面板、未知节点与错误排列。`view.css` 只组合两份来源。模块内先写基础样式，再按元素、状态与修饰符的覆盖关系排列，响应式规则收尾。
- 规则内声明按布局 → 尺寸/溢出 → 盒模型 → 边框/背景 → 排版 → 交互/效果排列；基础块先于上下文覆盖。
- 为保持 specificity 或模块局部性而保留的整块重复规则，需要在重复处注明原因；纯冗余的属性和选择器直接删除。
- oxlint 不替代类型检查，两者都要通过。

## 4. 测试分工

`pnpm test` 运行 `tests/**/*.test.{ts,tsx}`。测试按主题分目录，新增测试文件不需要更新本文；目录职责与具体用例以 `tests/` 为准，这里只记录无法从目录结构推断的约定。

### 4.1 Oracle 与样本

- oracle 的比较范围与真值边界见[解析器接入](./parser-integration.md#7-oracle-与回归)；失败时先确认是 parser 升级，还是语义或渲染回归。
- `tests/fixtures/samples/` 保存少量条目形态的静态样本，playground 通过 `import.meta.glob` 复用，不复制第二份正文；样本不随 npm 包发布。
- 一篇样本聚焦一类语法组合；新增语法点同步 `manifest.json` 并运行 `pnpm test tests/samples`。
- 真实语料回归不入库、不进 CI，语料由维护者提供。`pnpm corpus:extract --dump <mediawiki-export.xml>` 或 `--db <sqlite>`（需 `pages(title, pageid, ns, revid, text)` 表）按体积分层与特征模式抽样，页面写入 `.tmp-corpus/pages.json`，模板另导出为可导入的 `.tmp-corpus/templates.xml`。
- `pnpm corpus:verify` 对每个配置运行解析、准备与静态渲染，并用 Node 完整解析器比对 range 与结构，结果写入 `.tmp-corpus/report.json` 与 `summary.md`。range 差异、oracle 失败与渲染失败直接失败，预算拒绝等解析失败只记录分类。
- `CORPUS_BASELINE` 指向上一份报告时，状态与错误码变化直接失败，渲染输出变化的页面另存到 `.tmp-corpus/changed/`。`CORPUS_CONFIGS`、`CORPUS_LIMIT`（按桶轮转取页）与 `CORPUS_DIR` 控制配置、页面数与目录。
- 设置 `CORPUS_MEDIAWIKI_API`（站点 `api.php` 地址）后，`pnpm corpus:verify` 额外请求 `action=parse`，并输出 `live-report.json` 与 `live-summary.md`；`CORPUS_LIVE_CONFIG` 与 `CORPUS_LIVE_LIMIT` 控制对照所用配置与页面数。该对照只报告结构差异，不判失败，已知差异见[路线图](./roadmap.md#3-与-mediawiki-的其他已知渲染差异)；模板需先导入目标站点。

### 4.2 Consumer 与浏览器验收

- 类型解析、Vite 与 webpack 生产构建、view-only 入口、压缩产物在页面与 Worker 中的实际执行分别验收。只检查构建产物里的字符串不足以证明 parser 可用。
- 浏览器用例会记录未捕获异常、console error 与资源加载失败，任一出现即失败；失败时保留 trace、截图与错误上下文。
- 无障碍用例在生产 consumer 宿主中运行 axe（WCAG 2.1 A/AA）与键盘用例；axe 无法自动判定的项目需按规则登记原因，例外只能命中已登记的元素，未登记的项目按失败处理。屏幕阅读器人工抽查的进度见[路线图](./roadmap.md#1-无障碍人工验收)。
- Node 矩阵只验证 dist 的 parse 与 expand 冒烟测试，不要求旧 Node 安装开发依赖。

### 4.3 性能报告

- `pnpm bench` 生成 `test-results/bench/report.json` 与 `summary.md`，随后校验报告。运行错误、缺少必测阶段或空报告直接失败。
- 必测阶段与阶段名以 `tests/performance/validate-report.mjs` 和基准配置为准；新增阶段需要同步校验器。
- 阶段计时来自 `src/instrumentation.ts` 的 `WikitextStageSink`，默认关闭；基准通过编译与准备的 `profile` 选项按调用传入采样器，不存在模块级状态。
- `syntax-convert` 单独测量 token 树到源码语法树的转换：每次先解析出新 token 树，解析与配置复制不计时，避免复用上游位置缓存；报告同时记录语法节点数。修改定位逻辑前先保存基准报告，运行后在同一环境对比普通文章、宽列表/链接、空参数与文件参数。`pnpm bench` 会重建基准输出目录，playground e2e 会清理整个 `test-results/`，需要保留的对照报告须另存到该目录之外。
- 耗时变化只进入摘要，不设固定门槛。共享 CI 只适合同环境相对比较；更换机器或依赖后应重新建立基线。
- 性能目标与规模策略见[总体架构](./architecture.md#8-性能与规模)。

## 5. CI 与发布约定

流水线步骤与 job 范围以 `.github/workflows/ci.yml` 和 `publish.yml` 为准。下面几条是这些文件里查不到的要求：

- oracle、e2e 与 consumer/a11y 的验收不能省略。
- playground 只运行开发态 e2e。

## 6. 合规

- 项目代码按 GPL-3.0-or-later 分发；`wikiparser-node` 通过 npm 依赖引入，不把上游代码复制进仓库，也不修改它。
- 打包进产物的第三方依赖及其许可证文本登记在 `NOTICE` 与 `THIRD_PARTY_LICENSES`。引入新的第三方代码或改变打包范围时，同步更新这两个文件。
