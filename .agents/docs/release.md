# 构建与发布

本项目向 npm 发布组件库。`playground/` 只用于开发验收，文档站单独构建。发布前应验证使用者实际安装的入口、类型和样式，检查命令见[贡献指南](../../CONTRIBUTING.md#提交前检查)。

## 修改包入口

在 [`tsconfig.json`](../../tsconfig.json) 的 `compilerOptions.paths` 中按完整包名登记每个公共入口。每项只指向一个源文件，脚本入口集中在 [`src/entries/`](../../src/entries/)。[入口清单](../../build/entries.ts)从这些精确映射生成，区分脚本、样式和仅供类型使用的入口，供 tsdown、Vite、Vitest 和 Rspress 共用。`./package.json` 由构建工具自动导出。

[构建配置](../../tsdown.config.ts)指定模块格式、客户端指令、外部依赖和 CSS 打包方式。[包清单](../../package.json)声明运行时依赖、兼容范围和发布文件。构建会回写 `exports` 和 `inlinedDependencies`，应修改生成依据并审阅构建结果，避免手工维护生成字段。内联依赖的精确版本可能随实际解析结果变化。

[`build/declarations.ts`](../../build/declarations.ts) 使用 TypeScript 原生声明发射，保留公开声明引用可达的模块图，并按编译器解析结果规范化本地引用。`dist/types/package.json` 将共享声明图标记为 CommonJS；格式匹配的 `.d.ts`、`.d.cts` 入口直接重导出该图。脚本入口只允许具名导出。共享声明不表示两份 JavaScript 产物具有相同的运行时身份。

`/ast-types` 直接指向定义 `WikitextNodeMap` 的共享声明，是自定义节点的唯一模块扩展目标。不要在两种格式的入口中复制接口，或通过新的门面转发该扩展入口。公共 Context 只暴露本库与 React/HAST 类型，渲染器桥接表保留在内部 Context 中。

第三方类型引用保持外部模块身份，公开声明引用的包应列入 `dependencies` 或 `peerDependencies`，通过独立宿主验收确认可以解析。JavaScript 的内联规则独立维护，以保证 CJS 兼容性。

| 改动 | 同步检查 |
| --- | --- |
| 新增或拆分子路径 | 核对源码导出、`import` 与 `require` 对应的声明文件。需要客户端边界的入口须显式加入 `banner` 规则。检查[入口隔离与归档验收](./verification.md#入口隔离与归档验收)。 |
| 修改公开符号或类型 | 更新[运行时导出测试](../../tests/api/exports.test.ts)、[消费方类型用例](../../tests/consumer/types/)和双语 API 参考。类型检查覆盖 Node16、NodeNext 与 Bundler 解析；单侧模块扩展须同时适用于 ESM 与 CJS 的返回值及回调。 |
| 更换第三方工具 | React 保持外部依赖。默认解析器随库交付，按入口隔离。只提供 ESM 的运行时工具需要能在 CJS 产物中使用。两种格式均按浏览器条件解析，检查 [CJS 外部引用](../../tests/consumer/check-cjs-externals.mjs)，防止引入浏览器无法加载的 Node 内置模块。 |
| 修改样式入口 | 检查 [CSS 源码归属](./rendering.md#样式归属)、发布映射和 CSS 副作用声明。Lightning CSS 打包依赖并展开原生嵌套，产物不应残留相对导入或嵌套语法。 |

## 判断兼容性

包版本表示对使用者的兼容承诺，结构版本描述数据能否被正确解释，解析器版本标识语法来源。三类版本独立判断。支持范围和升级说明见[项目状态](../../website/docs/zh/project/status.mdx)。

- 评估**公共接口**时，检查是否删除导出、改变参数含义、收窄类型或提高 Node 或 React 下限。新增判别联合成员也要检查下游穷尽匹配。根据[兼容策略](../../website/docs/zh/project/status.mdx#版本与兼容策略)选择发布版本。
- 仅当**快照结构或解释规则**不兼容时，才递增受影响的 schema 版本。升级解析器不自动递增 schema，但需要重新检查来源坐标、渲染结果和缓存重建。同步双语 AST 参考中的版本，并运行[文档版本测试](../../tests/api/versionDocs.test.ts)。
- **历史快照的恢复承诺**适用于 1.x 中同一主版本、相应 schema 一致、来源可信的官方快照。判断旧版本兼容性要使用真实发布产物生成的样本。用当前源码重建历史样本会掩盖差异。缓存失效时按[快照恢复流程](./snapshots.md#缓存和恢复)重建。
- 修改**视图**时，检查根容器、基础语义、标题与引用导航、节点关联和公开样式入口是否保持可用。内部包装、属性顺序、自动前缀的具体字符串、补位数量和像素细节不作永久承诺。安全修复可以收紧危险输入的输出范围。

## 依赖与许可

开发依赖需满足本地工具链和 CI 使用的 Node 版本。安装新版本前检查[工作区依赖策略](../../pnpm-workspace.yaml)中的最短发布时长及覆盖项。

项目按 [MIT](../../LICENSE) 分发，根目录 `LICENSE` 保留标准正文。引入第三方代码、资源或改变内联范围时，对照构建生成的 `inlinedDependencies` 核查[依赖声明](../../build/third-party-licenses.txt)中的署名与许可文本。构建将两份文本合并为 `dist/LICENSE`，随 npm 包提供。

## 执行发布

1. 确认[持续集成](../../.github/workflows/ci.yml)通过。验证任务运行 `pnpm test:package`，上传通过验收的 npm 归档。Node 矩阵从该归档安装并验证解析与展开。React 18 矩阵使用匹配的类型和运行时检查源码，再安装同一归档验证导出、声明和服务端渲染。
2. 依据实际兼容影响选择版本，尤其要检查依赖升级对运行环境下限的影响。用 `pnpm release <version> --dry-run` 预览拟发布版本和说明。发布说明从 Conventional Commits 生成，破坏性变更应写明升级要求。
3. 确认发布时，用 `pnpm release` 交互选择版本，或显式指定增量或版本号。[release-it 配置](../../.release-it.ts)负责更新版本、提交、创建并推送标签、创建 GitHub Release。GitHub Release 需要 `GH_TOKEN`。
4. 推送版本标签会触发 [npm 发布工作流](../../.github/workflows/publish.yml)。工作流复用持续集成，等待全部矩阵通过，再在 `npm-release` 环境中下载本次验证的归档。确认归档内的版本与标签一致后，用 OIDC 直接发布该文件。正式版本使用 `latest`，预发布版本使用预发布标识的第一段。发布后分别核对 GitHub Release 和 npm 版本及分发标签。
