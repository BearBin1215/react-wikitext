# 设计决策

文档类型：决策记录（Informative）

用途：记录会影响未来改动的选择、理由、被否方案与风险。公共接口以[文档站 API 参考](../../website/docs/zh/api/index.mdx)为准，渲染行为以[渲染规范](./rendering-spec.md)为准，系统职责与边界见[总体架构](./architecture.md)；未完成事项见[路线图](./roadmap.md)。

## 1. 产品与运行时边界

**决策**：React 组件库，浏览器优先，ESM/CJS 双产物；不引入 UI 框架、CSS-in-JS、远程字体或后端。

**理由**：组件要嵌入宿主页面，样式、CSP 与运行时必须可控；纯前端可离线运行，不依赖 Wikimedia、CDN 或图片域名；ESM/CJS 同时覆盖现代打包器与 Node 使用方。

**约束**：不内建 SSR/RSC 数据流；React 入口以客户端组件形式发布（产物带 `"use client"`），服务端渲染由 `/parse` + `/hast` 预准备快照实现。库不主动请求远程资源，图片与内部链接导航由宿主 resolver 决定；分发遵循 GPL-3.0-or-later。

**被否方案**：Parsoid（需要服务端运行时）、`wtf_wikipedia`（抽取器而非忠实 AST）、自研 parser（成本不可接受）。

## 2. 语法树、语义 AST 与 HAST 分离

**决策**：采用 `parser → 源码语法树 → wiki 语义 AST → HAST → React`。源码语法树可选保留；语义 AST 是公共显示模型；HAST 是框架无关的 HTML 中间层。

**理由**：上游 token 形态与公共语义 API 解耦；段落、列表项、表格行与 HTML 配对在语义阶段形成，React 层不扫描源码；HAST 能复用 rehype、`hast-util-sanitize` 与 JSX runtime，同时保持准备结果可序列化、可进入 Worker、可交给其他消费方；`/ast`、`/hast`、`/unified` 不依赖 React，也不加载默认 parser，可分别测试与缓存。

**约束**：语义转换必须保留 `origin`（`sourceId` + `start`/`end`），生成节点不伪造来源；不另存第二份行列；实体只在语义转换时解码一次；不引入 mdast，也不声称任意 remark 插件可处理 wikitext。

**被否方案**：语法树直接转 HAST（显示与语义工具仍依赖上游 token）；先统一为 mdast（模板/参数/文件/扩展需要大量自定义节点，不能自然获得 remark 生态）。

## 3. 解析器与渲染入口解耦

**决策**：固定 `wikiparser-node@2.2.2` 浏览器 IIFE；默认适配器、IIFE 加载与配置快照只属于根入口的 `Wikitext` 与 `/parse`；`/expand`、`/worker` 与 `/unified` 接收宿主注入的 parser。只渲染已准备文档的宿主使用 `/view`，该入口不加载 parser。

**理由**：源码组件必须解析源码，放在根入口符合库的主用途；只渲染的宿主仍可通过 `/view` 避免全局 `Parser` 初始化；解析器接口与默认实现分离，自定义 adapter 可输出相同语法树而不加载 IIFE；配置在工厂创建时快照，避免每次解析隐式修改全局配置。

**约束**：精确锁定单一版本，不提供兼容区间，也不支持多版本并存或隔离加载；`loadParser` 在模块加载时捕获 `globalThis.Parser`，宿主页面已有同名全局会被覆盖；解析前统一 LF；CRLF 与展开造成的位置差异由来源图的 `normalize`/`invocation`/`value` 片段显式记录，经 `mapSourceSpan` 映射，禁止直接对原文 `slice`；Node 完整版只用于 oracle；替换 parser 需要单独验证语法事实与 oracle 基线。

## 4. 强类型语义 AST 与来源

**决策**：使用判别联合与明确的节点族；`unknown` 表示除扩展标签外的未识别结构，原类型保存在 `parserType`。节点带 `id` 与可选 `origin`；快照不保存 `flat`、Map、父指针，也不保存第二份行列。

**理由**：消费方可按 `node.type` 窄化访问字段，减少断言与上游细节泄露；模板参数、文件说明作为真实子树，避免在同一内容上维护多份派生字段；惰性索引避免序列化重复整棵树，也允许 Worker/JSON 后重建；id 在插件复制/插入后重新分配，保证快照内唯一。

**约束**：id 不承诺跨编辑稳定，源码定位依赖 range/type 恢复；自定义节点需要同时扩展 `WikitextNodeMap` 与准备阶段 `handlers`；公开快照只读，运行时隔离依靠克隆工作树，而不只依靠 TypeScript `readonly`。

## 5. 分阶段 unified 插件

**决策**：`wikitextPlugins` 处理语义工作树，`rehypePlugins` 处理 HAST；同步与异步准备分开。`/unified` 只提供 `createWikitextProcessor`：它在内部按固定顺序拼装解析、语义插件、HAST 插件与最终清洗，宿主通过 `useWikitext` / `useHast` 分阶段注册插件。

**理由**：插件能读取和改写真实语义字段，同时保留原始解析快照；unified 是成熟处理流程，同步与异步返回类型不混用。单独导出 parse / rehype / finalize 插件时，运行时无法阻止插件排在最终清洗之后：后续插件返回新树会让快照与实际输出分叉，原地修改会把未清洗内容带进已完成的快照。把最终阶段收进处理器后，顺序由构造方式保证，而不是靠文档约定。

**约束**：同步准备遇到异步插件抛 `ASYNC_PLUGIN_IN_SYNC_PATH`，不静默忽略；插件后的语义树重新检查节点数与深度并重分配 id，查询缓存随之失效；`/unified` 不导出 raw 插件，宿主无法把插件排在清洗之后；目录相关设置只在准备选项中出现，解析选项不重复定义；处理器每次运行创建新的 VFile，运行之间不共享状态。

**被否方案**：保留公开的 raw 插件并依赖调用方排序；在 finalize 上增加运行时标记来事后检测乱序（无法检测原地修改）；任意命名生命周期、隐藏全局插件或 middleware 注册表。

## 6. resolver 只返回数据

**决策**：链接与图片 resolver 只返回纯数据对象、`null` 或 `undefined`，不返回 ReactNode；三种返回值的含义在两者间保持一致。

**理由**：HAST 转换不依赖 React，准备结果可序列化、可进入 Worker、可交给其他渲染器；富 React label 通过 `semanticComponents.link` 覆盖，转换层只接收普通数据；各个 resolver 共用同一条空值规则：`undefined` 表示没有意见、交给默认行为，`null` 表示明确不处理（链接不生成导航，图片保持占位），对象表示自定义数据，避免依赖真假值推断。图片 resolver 接受 `undefined`，与链接 resolver 保持对称。

**约束**：`context.document` 是原始解析快照，`context.ast` 与 `context.node` 是本次工作树；resolver 返回的 URL 与插件写入的 URL 都经过最终验证；只有 resolver 返回并通过校验的图片 `src` 被授权，默认不启用插件图片。

## 7. 最终统一清洗与受控 policy

**决策**：在 rehype 插件之后统一使用 `hast-util-sanitize` + wiki schema；默认策略保持严格，允许通过 `policy` 扩展相对链接、相对图片、插件图片、额外标签、剥离标签与 class 模式。

**理由**：插件可能写入危险属性或资源，安全阶段必须在所有内容转换之后；不能直接用 GitHub 默认 schema，标签整对降级、URL 规范化、HTML 属性来源、占位语义与外链属性需要明确实现；policy 提供有意义的选项，但不提供无条件关闭清洗的开关。

**约束**：源码 HTML 的 `id`、`style`、事件属性不会原样输出；绝对 HTTP(S)/mailto 链接默认只补 `nofollow`（`_blank` 时追加 `noreferrer noopener`），相对链接在 `_blank` 时补安全 token，`target` 只允许 `_blank`/`_self`；未授权图片被移除并产生诊断；自定义组件与插件属于可信程序，库不保证其输出的 HTML 仍符合白名单。

## 8. 标题实例隔离

**决策**：准备阶段生成逻辑标题锚点；视图在默认 `instance` 策略下追加实例前缀，`mediawiki` 保留裸锚点，`none` 不写 id。

**理由**：同一份准备结果可以安全用于多个视图，默认不会产生 DOM id 冲突；实例映射只处理受控 id、`#fragment` 链接与 `headers`，不运行插件或源码扫描；与 MediaWiki 裸锚点兼容作为显式选择保留。

**约束**：`mediawiki` 可能与其他实例或宿主冲突，需要调用方自行协调；切换 labels 或策略需要重新准备，但不需要重新解析。

## 9. 转换后预算与同步边界

**决策**：在解析预算之外，准备阶段对插件处理后的语义树再次执行固定节点数与深度上限；解析与准备保持同步，另提供异步准备。

**理由**：插件可能复制或生成大量节点，解析时的预算不能覆盖插件后的规模；React 渲染前必须完成转换，把异步调度留给调用方更可控。

**约束**：同步 parser 无法中途取消，Worker、防抖与过期结果丢弃由调用方/playground 实现；解析预算按选项合并后传给 adapter 构造，默认适配器据此提前停止，工厂仍校验返回树；上游 token 解析同步完成，预算不提供中途取消保证；准备预算与恢复渲染快照的 HAST 预算分别固定。

## 10. 工程与交付

**决策**：单仓“库 + playground”；tsdown 多入口构建；playground 内部使用，不交付。ESM-only unified/HAST 工具连同传递依赖打包进库产物，React 与 parser 保持 external。

**理由**：当前规模不需要 monorepo，playground 与库共享 fixtures、类型和测试工具；tsdown 能直接产出多入口 ESM/CJS 与声明文件，样式文件由构建复制；CJS 使用方不应在同步路径直接 `require()` ESM-only 包。

**约束**：playground 只通过 package 公共入口消费库，导入边界由静态测试与 consumer 隔离脚本检查；新增打包依赖由构建写入 `inlinedDependencies`，并需同步 `THIRD_PARTY_LICENSES`；库产物是唯一交付物。

## 11. 模板展开作为可选前置阶段

**决策**：提供独立的异步 `/expand` 阶段，公共入口是 `createWikitextCompiler`；模板源码由 `provider.open()` 在每次编译开始时固定一个快照提供（离线用 `createTemplateTableProvider`）。编译器在源码语法树上按不可变 frame 求值，把展开结果重新解析为 `WikitextParsedSnapshot`，并用同一来源图记录输入、模板原文、有效正文、展开产物、片段关系与调用记录。默认不启用；可恢复失败保留调用并记录诊断，最终解析失败退回原始 LF 快照，`failureMode: "throw"` 整次抛错。

**理由**：展开结果仍然是 wikitext，只有重新解析，参数和函数生成的表格、标题、列表与链接才能进入正常语义阶段；默认不启用让不需要模板的宿主保持零成本；模板来源与站点配置属于宿主环境，provider 比库内抓取更可控；单一来源图让页面坐标、模板坐标与展开坐标可以互相映射，避免调用方维护多套偏移。

**约束**：只支持无站点依赖的纯 wikitext 子集；`#invoke`、站点状态函数、模板重定向与完整标题规范化不在库内实现；模板表按请求标题精确匹配，不匹配短标题、别名或省略 `Template:` 前缀的键，键由宿主整理；循环检测按词法 frame 路径判断，参数值在调用方作用域求值，因此 `{{T|{{T|x}}}}` 不视为循环而模板体自递归仍被检测；不提供自定义函数 hook 或独立 Node/构建期后端；同步 parser 执行期间不能保证立即取消（Worker 可以终止执行域）；实时调度使用 `/preview`，主线程与 Worker 结果等价。

**被否方案**：把展开放进 `/hast` 或 `/view` 隐式执行；在 View 上加载模板来源；公共 `createTemplateResolver` 工厂与标题 `normalize` 选项，把模板来源适配留在展开入口内部；用语义 AST 作为求值输入；在浏览器内打包上游 Node 版 `wikiparser-node` 的完整展开；内建 Lua、站点扩展或远程抓取；只提供 Node/构建期展开。

## 12. 渲染范围与非目标

**决策**：

- TOC 只做简单目录：`__TOC__` / `__NOTOC__` / `__FORCETOC__` 与基础层级展示，支持阈值、多列与关闭；不做目录定位或滚动联动。
- 引用支持分组、命名定义与注释回链；没有匹配列表标记的脚注自动在文末显示。
- 分类在正文底部展示为列表。
- 复杂 `rowspan` / `colspan` 做版面计算，不只传递数值。
- 魔术链接只输出纯文本：`ISBN` / `RFC` / `PMID` 生成 `text` 节点，不生成外链；需要外链时由宿主在解析前预处理源码。
- 列表项只支持同行块级 HTML（`div`、`pre`、`table` 等），不支持多行块内容或 wikitext 表格。
- wikitext 嵌套表格降级为源码卡片。
- 扩展标签统一使用 `extension` 语义节点，包括没有专门默认展示的标签；未专门支持的标签保留名称、属性与内部原文，按块级或行内源码卡片展示。
- 默认输出的 DOM 结构尽量贴近 MediaWiki 1.43 的结构与 class；具体 DOM 由[渲染规范](./rendering-spec.md)定义。源码 `id` 与事件属性丢弃；`style` 只保留安全子集的排版声明，非法声明产生诊断。
- 以下能力明确为非目标：自定义展开函数 hook、独立 Node/构建期展开后端、编辑器 SDK、大文档虚拟列表。

**理由**：优先覆盖常见阅读路径；目录交互与嵌套表格解析的成本明显高于当前收益。独立片段可能缺少显式引用列表，自动显示余下脚注可以保留阅读信息。扩展标签共用同一种节点形状，宿主可以用现成的语义组件按名称接管站点扩展标签，也避免同一类标签同时出现在 `extension` 与 `unknown` 中。

**约束**：表格版面计算需要独立的布局实现，不能只依赖 CSS；未专门支持的扩展标签不递归渲染内部节点，不承诺完整语义。

## 12.1 兼容基线与技术决定

- 解析预算超限时整页失败（`SOURCE_TOO_COMPLEX`），不截断节点；截断会伪造结构与来源。
- 产物 target 为 ES2022，依赖 `structuredClone`，不提供 fallback（快照需要保留 `undefined` 与普通对象语义）。Node 与浏览器基线以 `package.json` 与 CI 为准。
- parser 全局约束见[解析器与渲染入口解耦](#3-解析器与渲染入口解耦)；`style` 子集规则见[渲染规范](./rendering-spec.md#103-属性)。

## 13. 已知风险

| 风险 | 缓解 |
| --- | --- |
| IIFE 被 tree-shake | 运行时读取锚点 + 浏览器 e2e + Vite consumer |
| parser 升级改变 token/API | 升级清单 + oracle + range/attr fixture + 默认配置同步测试 |
| CRLF/range 偏移 | 解析前归一化；语法树与 Node `json()` oracle 对比 |
| HTML/表格/列表 token 形态特殊 | 语义归一化 + 独立 fixture；嵌套表格明确降级 |
| 插件绕过安全阶段 | `createWikitextProcessor` 内部固定最终阶段 + 最终统一清洗 + 插件/图片授权测试 |
| 插件扩大树规模 | 转换后节点/深度预算 |
| 大文档阻塞输入 | 源码/节点上限 + playground Worker + 只展开可见树 |
| 多版本 parser 覆盖全局 | 导入后立即捕获 + 文档明确不支持并存 |
| 展开源码不可信 | 重新解析 + 现有语义清洗 + 不执行 HTML、不内建 Lua |
| 展开递归或结果膨胀 | 循环检测 + 深度、调用次数与长度预算 + Worker |
| 展开结果坐标错位 | 单一来源图 + 带 `sourceId` 的 span + 诊断主 `location` + `mapSourceSpan` 覆盖率 |
| ESM-only 工具在 CJS 失败 | 强制打包 + `tests/consumer/isolate-*.cjs` + 类型 consumer |
| CJS 产物取到 `node:*` 分支 | tsdown `inputOptions.platform = "browser"` + `check-cjs-externals.mjs` |
| 恢复快照被当作不可信输入 | 明确 policy/labels/authorizedImages 属于可信边界；文档与类型注释同源 |
| GPL 合规遗漏 | LICENSE/NOTICE/THIRD_PARTY_LICENSES + 发布前检查 |

## 14. 归一化位置、最终整理与状态归属

**决策**：

- 行内片段是判别联合：来自源码的片段必须同时提供 `text` 与 `start`，裁剪时同步前移起点；列表连接空格等合成文本走 `generated` 分支，不带 `origin/position`。
- 归一化只建一次源码行索引，列表按二分定位行与节点窗口；块级深度统一由 `NormalizeContext.maxDepth` 约束，超限抛 `SOURCE_TOO_COMPLEX`，不静默截断或抛原生 `RangeError`。
- 文件参数的具名键只在 `ast/file-options` 定义一次，语法解析与语义派生共用；同义关键字统一后写覆盖。
- 最终 HAST 只有一个整理点：`toHast` 只产出语义属性与 `__TOC__` 占位，finalize 统一应用链接/图片 policy、引用 id、标题锚点与目录阈值。
- prepare 与 restore 共用同一组固定 HAST 预算，保证库产生的合法快照总能恢复。
- playground 只有一个状态来源：`session/usePlaygroundSession` + reducer 持有源码、选项、面板、树类型与选区；派生出的 doc、prepared、facts 与复现输入不存入 state；解析调度不持有输入源身份。

**理由**：这些问题的共同原因是“同一份数据有多个生成方”或“协议依赖隐含约定”。拆分按职责与数据来源决定，不以文件长度为依据。

**约束**：生成节点不得伪造位置；`sanitize` 与 `rel`、`toc` 与 `references`、normalize 标签分类与 `stripTags` 保持分离，不合并成单一表。

## 15. 版本、快照与兼容策略

**决策**：

- 0.x 的破坏性变化进入新的次版本系列；1.x 的破坏性变化按 SemVer 处理。判别联合新增成员需要检查消费者的穷尽匹配。
- AST、syntax 与 render schema 独立维护；parser 升级必须执行快照与 oracle 回归，但不自动递增所有 schema。
- 1.x 接受同一主版本、schema 相同、来自可信边界的官方快照；未知 schema、其他主版本与第三方自造快照保持稳定拒绝。
- 渲染快照定位为可重建的缓存；重建优先用受支持的 AST，AST 不支持时重新解析原始源码。
- 公开 DOM 与样式承诺限定为根容器、基础语义、导航关系与稳定 class 集合；外观、内部包装节点与补格数量不纳入永久承诺。
- 不建设通用快照迁移框架；预发布历史不自动纳入 1.x 承诺。

**理由**：包版本、数据 schema 与 parser 版本回答不同问题，混为一谈会让缓存、恢复和升级决策互相牵连。把渲染快照视为缓存，可以在保持安全边界的同时允许重建；把公开 DOM 承诺限制在语义与稳定入口，可以避免把内部布局误当成对外承诺。

**约束**：恢复仍把 policy、labels 与 `authorizedImages` 当作可信输入；自定义语义节点与插件私有数据由宿主负责迁移。历史 fixture 只能由真正发布的产物生成，不能用当前源码重生成后覆盖。安全修复可以改变危险输入的 DOM。

## 16. 依赖、打包与解析器边界

**决策**：

- 保留精确版本的 `wikiparser-node` IIFE，不 vendor；升级以生产 consumer 的浏览器执行为准。
- 正式支持 Vite 与 webpack 5，其他打包器不承诺。替换 parser 需要重新比较语法覆盖、range、许可证、包体积与迁移成本。

**约束**：改变支持范围、parser 版本或打包策略需要可复现证据；新增打包器支持不能只凭一次本地成功。

## 17. 按需重构

- 不按文件长度重构；新增扩展标签能力、跨树 range 需求或组件分派缺陷时再改。
- `WikitextFragment` 保留透明布局容器（`display: contents`）；block 模式产生 `div`，不提供外层盒子。
- handler 覆盖层保留：`undefined` 回退内建转换，`null` 丢弃节点。

## 18. 补位格预算降级

**决策**：保留固定的 HAST 节点预算，不提高上限。最终 HAST 节点数超限时，在最终整理阶段省略语义 wiki 表格行末由库生成、完全为空且没有 `data` / `data-node-id` 的补位单元格；每张受影响表格记录一条 `TABLE_FILLER_BUDGET_EXCEEDED` 警告。只有满足上述条件的库生成补位格会被删除；普通单元格、HTML 表格的补位格与插件写入或修改过的单元格都保留。省略后仍超限或深度超限时保持整页失败。

**理由**：补位格是库为逻辑网格生成的展示结构，不是作者内容；让一个稀疏表格阻断整篇文章，比让短行少一段尾部空白更差。该规则只在已经无法完整渲染时触发，未超限文档的 DOM 完全不变；恢复快照不会重新生成补位格，因此不需要 schema 迁移。继续提高预算只会推迟问题并扩大内存与拒绝服务面。

**被否方案**：提高 50,000 节点上限（无界放大仍在）；平时就不生成补位格（改变所有表格布局）；无条件省略全部补位格（无必要地改变普通文档）；提供公开开关（把产品取舍转嫁给宿主并扩大测试矩阵）。

**约束**：省略必须发生在安全清洗与最终整理之后、预算校验之前，只删除每行末尾连续的空补位格；同步准备、异步准备与 `/unified` 处理器共用同一实现。诊断码进入公开词表，HTML 表格的限制写入文档。补格数量不是永久 DOM 承诺，但省略行为是固定预算的一部分，不能由 prepare 选项关闭。

## 19. 公共 API 收敛（2026-11 审阅）

**决策**：

- 错误处理只有一条接管路径：`fallback` 提供后不渲染内置错误容器；`onError` 只接收库错误，错误阶段与诊断共用同一套阶段词表，`severity` 表示内容受损程度，不代表调用失败。
- 解析快照 `meta.limits` 记录实际生效预算，`WikitextParser.resolveOptions()` 暴露同一份值；预算必须是正的安全整数。
- `MEDIAWIKI_CONFIG` 深冻结；`createMediaWikiConfig` 做深层覆盖并返回校验后的副本。
- 运行时拒绝把渲染快照交给准备阶段、把解析快照交给视图。
- 诊断只保存在快照上，两个序列化入口共用同一套诊断校验；恢复渲染快照时必须存在 `meta.limits`。

**理由**：审阅发现的共同问题是“同一事实有多个入口或没有出口”：诊断只存在于快照、生效预算不可读、配置常量可被就地修改。把快照变成唯一事实来源、把生效值写进快照，可以消除这些隐式约定。

**约束**：`labels` 仍写入渲染快照，换文案需要重新准备；解析快照与渲染快照是两个类型，用 `kind` 区分；视图属性统一为 `snapshot`。其余未实施方向见[路线图](./roadmap.md#4-api-审阅留下的方向)。

**被否方案**：只做改名而不改变入口模型；把 `labels` 移出快照（服务端与客户端需要各自提供同一份文案，与当前快照自洽性冲突）；把 `<Wikitext>` 改成默认异步（需要 React 19 的 `use()`，与当前 React 18.2 下限冲突）。后两项作为后续方向登记在[路线图 §4](./roadmap.md#4-api-审阅留下的方向)。

## 20. 公开前缀

公开 class、CSS 变量与 data 属性使用 `wikitext-` 前缀，不使用其他前缀的别名；`mw-*`、`catlinks`、`reference` 等 MediaWiki 兼容类名不变。内部 data 标记与 Parsoid 的 `data-wikitext` 共享词根但名称不同，清洗按精确名单排除源码注入。

## 21. 调试组件作为独立 `/devtools` 入口

**决策**：AST 调试树与节点检查器作为独立的 `react-wikitext/devtools` 入口发布（附 `devtools.css`），`AstTree` 同时接受解析快照与渲染快照。树类型属性命名为 `kind`；受控选中用 `string | null` 表示，非受控选中按树类型分别保存，并在文档更新后按类型与区间恢复。选择恢复辅助函数与节点查询随组件公开。

**理由**：调试面板此前只存在于 playground，消费方无法使用；直接导出内部名称会把实现术语带进公共 API，因此组件按用途命名。解析快照与渲染快照的结构足够接近，统一为 `AstTreeDocument` 后两者都能检查。选择与展开状态在重新解析后会失效，公开按类型与 range 恢复的辅助函数，宿主不必复制 playground 的恢复逻辑。独立入口让 `/devtools` 只加载 React 与 `/ast`，根入口、`/view` 与 `/hast` 不增加依赖。

**被否方案**：从根入口或 `/view` 直接导出（把调试代码带进正式渲染入口）；只导出组件而不导出恢复辅助函数（消费方仍需复制内部逻辑）；在组件内部忽略受控属性（无法与编辑器或 URL 状态同步）。

**约束**：`/devtools` 不依赖 parser、`normalize`、`hast`、`unified` 或 `view`；构建产物 `/devtools` 带 `"use client"`。调试组件不进入正式渲染链，不运行插件、resolver 或清洗。节点 id 只在一份快照内唯一；语义树与源码语法树都使用路径式 id，跨树同名不代表同一个节点。选择恢复只按类型与区间匹配，生成节点没有区间时无法恢复。默认文案为英文，宿主通过 `labels` 覆盖。

## 22. 样式源码使用原生嵌套并在构建时展开（2026-11）

**决策**：`src/styles/` 使用原生 CSS 嵌套组织选择器；构建在 `copy` 之后通过 `build:done` 调用 lightningcss，仅启用 `Features.Nesting` 展开为平铺规则，不内联 `@import`。`dist/styles.css` 与 `dist/devtools.css` 继续 `@import "./tokens.css"`，`tokens.css` 单独发布；源码只使用标准嵌套（`&`、后代/子代、规则内 `@media`），不使用 `&--` / `&__` 拼接。

**理由**：原生嵌套能消除重复的长父选择器，收益集中在 `figure.wikitext-file--media[typeof~="..."]`、`.wikitext-toc` 与 `:where(.wikitext-view)` 分组。CSS 通过 `copy` 发布，需要保留 watch 监听与三份独立文件，因此不能使用只处理 JS 模块图的 `@tsdown/css` 管线；直接调用 lightningcss 可以只展开嵌套，不改变文件布局、`@import` 与既有 exports，也避免 `@tsdown/css` 的 tsdown 精确版本绑定和更高 Node 要求。

**被否方案**：`@tsdown/css` 或 CSS 入口（会内联 tokens，默认合并成单文件或需要空 JS 入口，且构建 Node 下限更高）；PostCSS + `postcss-nesting`（额外依赖与工具链，收益相同）；Sass/Less（引入完整预处理器，超出嵌套这一需求）；手工维护展开产物（易漂移）。

**约束**：展开必须发生在 `copy` 之后；ESM/CJS 双格式构建会并发触发 `build:done`，实现必须从源码读取并串行写出，不能原地读改写 `dist`。`tests/consumer/dist.test.cjs` 用同一 transformer 复核三份 CSS 已幂等展开。原生嵌套不能拼接 BEM 后缀，`.wikitext-*--*` 与 `.wikitext-*__*` 仍需作为完整选择器书写；需要祖先上下文的规则可用 `.ancestor &`。`&` 位于选择器中段时展开器可能生成 `:is(父选择器)` 包装：父选择器是单一复合选择器时 specificity 不变，父选择器是列表时 `:is()` 取最高特异性，不能逐项等价。

## 23. 预览调度与阶段计时的边界（2026-11）

**决策**：`/preview` 负责防抖、请求身份、旧结果保留与过期丢弃，`/worker` 只提供消息处理器、由宿主创建 Worker。playground 继续使用自有 Worker 调度与协议（解析一次、按选项多次准备），不迁移到 `/preview`。阶段计时由 `profile` 选项按实例注入，编译器与准备管线各自持有，默认关闭。

**理由**：公共 executor 的约定是“编译并准备、返回渲染快照”，而 playground 需要在解析后按渲染选项反复准备，其协议还携带配置键、预算与展开开关。把公共调度与内部工具的职责合并进同一个公共 API，会让内部工具的需求反向塑造库本体。阶段计时按实例传入，不共享模块状态，并发编译或并发准备不会串扰；关闭时只多一次判断。

**被否方案**：让 executor 返回解析快照（`WikitextView` 无法直接使用，公共约定变得模糊）；继续使用模块级 sink（并发采样串扰，且需要文档提醒宿主不要开启）；playground 改为每次选项变化重编译（失去准备缓存演示，且更慢）。

**约束**：`profile` 只接收普通函数，不能跨 Worker 传递；阶段名由 `WikitextStageName` 统一，编译器与准备阶段共用一张表。playground 与库的接口只允许公共入口，不能从 `src/` 直接导入。

公共 Worker transport 按实例分配通信编号，不能复用 Hook 的局部 `requestId`；同一 Worker 由一个 transport 管理，多个预览共享其 executor。取消先结束本地等待，再通知 Worker；Worker 故障使现有请求全部失败并拒绝新请求，由宿主重建实例。transport 释放 Worker，handler 的解绑取消等待并停止回复，编译器仍由宿主管理。相关实现见 [`preview/workerTransport.ts`](../../src/preview/workerTransport.ts) 与 [`worker/handler.ts`](../../src/worker/handler.ts)。

## 24. 空行与段落换行（2026-12）

**决策**：

- 段落装配改为逐行状态机，对齐 MediaWiki `BlockLevelPass` 的 `lastParagraph` / `pendingPTag`：空行按数量生成附着或独立的 `lineBreak`，块级结构会清空待定的段落标签；注释独占行按预处理器规则连同换行吞并；文档根在末尾补一个虚拟空行。
- 新增生成节点 `lineBreak`，不带 `origin`；HAST 输出 `<br>`。不复用 `htmlElement` 的 `br`，以免与源码 `<br>` 混淆。
- `AST_SCHEMA_VERSION` 保持不变：新增节点类型属于附加变更，旧快照恢复不受影响。

**理由**：空行数量与奇偶直接决定 `<br>` 的位置，必须在语义层保留；放进共享的 `normalizeBlocks` 后，根、`blockquote`、表格单元格与 HTML 块容器的空行计数与 `<br>` 位置一致。注释吞并与 EOF 尾行影响分段计数，简单近似会在边界上产生多余或缺失的 `<br>`。

**被否方案**：在 HAST 或 React 层按源码空白补 `<br>`（语义树没有空行信息）；复用 `htmlElement`（与源 `<br>` 混淆且需要伪造来源）；按空行串长度直接插入独立段落（不匹配 MediaWiki 的附着/独立交替）。

**约束**：与 MediaWiki 仍有若干容器级差异，登记在[路线图](./roadmap.md#21-空行与段落规则的已知偏差)；没有对照证据时不要继续微调这些边界。

## 25. 行首空格预格式化（2026-12）

**决策**：

- 块级归一化按删除注释后的行首空格判定（制表符不算），生成新语义节点 `preformatted`；HAST 输出 `<pre class="wikitext-pre">`，子节点仍是行内节点，粗体、链接、模板与行内 HTML 继续解析。逐行规则见[渲染规范](./rendering-spec.md#31-段落与文本)。
- `blockquote` 内容（含嵌套容器）禁用；wikitext 表格单元格与 `div`、`center` 容器启用；列表遇到行首空格行即结束。换行以生成文本片段保存，节点带源码行 `origin`，生成换行不带来源。
- 表格起始行（首个非空白内容为 `{|`）与单元格首行不参与判定：MediaWiki 先于预格式化处理表格，缩进的 `{|` 按表格渲染，单元格首行等效于 `<td>` 行。

**理由**：行首空格是常见排版构造，需要保留 `<pre>` 与缩进；解析器的语法树没有对应 token，只能在按行扫描的块级状态机中判定。行内标记不转义，避免与源码 `<pre>`（原文容器）混淆。

**被否方案**：复用 `htmlElement`/`extension` 的 `pre`（会与源码 `<pre>` 混淆，且需要伪造属性与来源）；在 HAST 层按源码空白补 `<pre>`（语义树没有块级行信息）；把行内标记转义为纯文本（与 MediaWiki 实际输出不符）。

**约束**：跨行注释/模板的行首判定与 HTML 表格单元格限制见[路线图](./roadmap.md#21-空行与段落规则的已知偏差)。

## 26. 表格单元格首行与续行分段（2026-12）

**决策**：

- 表格单元格内容恒按块级归一化；首行与 `|`/`!` 标记同处一行，内容直接输出、不包 `<p>`，也不参与行首空格预格式化；其后的非空续行按普通行规则分段。
- 新增块级选项 `cellFirstLine`，同时控制单元格首行的分段与行首空格预格式化判定；该选项不向嵌套容器继承。
- caption 内容保持行内归一化，不生成段落。

**理由**：MediaWiki `handleTables` 把单元格首行留在 `<td>`/`<th>` 开标签行上，`BlockLevelPass` 不给该行包段落，续行才进入段落、列表与预格式化规则；本库原先在单元格不含块级结构时把整格内容按行内合并，多行单元格因此与 MediaWiki 不同。语义层直接生成现有 `paragraph` 节点，HAST 与 React 无需新增结构。

**被否方案**：在行内归一化结果上按行插入 `<p>`（需要另做列表、预格式化与空行 `<br>` 规则，无法复用块级状态机）；只修正含块级结构的单元格（没有块级结构的多行单元格仍与 MediaWiki 不一致）。

**约束**：单元格续行中块级结构两侧的散落文字不包段落，见[决策 27](#27-块级结构两侧散落文字的段落归属2026-12)。

## 27. 块级结构两侧散落文字的段落归属（2026-12）

**决策**：

- `normalizeBlocks` 新增块级选项 `blockGapParagraphs`（默认 `true`），控制块级结构两侧的散落文字是否生成 `paragraph`；该选项不向嵌套容器继承，每个容器需要自行指定。
- 文档根与 `blockquote` 内容保持 `true`；wikitext 表格单元格、HTML 源 `td`/`th` 与按块级归一化的其他 HTML 容器（`div`、`center`、`table` 等）使用 `false`，散落文字直接作为行内节点输出。

**理由**：MediaWiki `BlockLevelPass` 在任何容器内都不给块级标签行的文字包 `<p>`；之后的 Remex 整理只为 body/blockquote 下的裸文本补段落（`RemexCompatMunger` 的 p-wrap），表格单元格与其他 HTML 容器内保持裸文本。原先所有容器都按根规则处理，单元格续行与 HTML 容器的块级结构两侧因此多出 `<p>`。

**被否方案**：只在表格单元格上做特例（HTML 容器仍有同类差异，也无法解释容器差异的来源）；在 HAST 阶段按节点位置删除段落（丢失源码来源，且无法区分真实段落与散落文字）。

**约束**：禁止标签仍按标签位置结束段落，不受该选项影响。引用列表由 HAST 阶段按实际输出决定段落边界；HTML 容器边界行的处理见[决策 28](#28-html-容器边界行的段落归一化2026-12)。

## 28. HTML 容器边界行的段落归一化（2026-12）

**决策**：

- `div`、`center`、HTML `td`/`th` 的开、闭标签所在行通过块级归一化选项显式标记；这些行的散落文字保持行内输出，只有容器边界之间的行进入段落与空行状态机。
- `blockquote` 继续使用段落化规则，但同样把标签边界传入归一化状态机；纯文本未闭合容器延续原有行内输出，含块级结构或缩进预格式化行的未闭合容器仍进入块级规则。
- HTML 单元格的续行可使用缩进预格式化；首行仍由表格单元格规则直接输出。

**理由**：MediaWiki 的 `BlockLevelPass` 以物理行处理 HTML 容器，开闭标签所在行与容器内部行的段落归属不同。将边界作为语义归一化输入，可以在保留 `origin`、空行和预格式化信息的同时复用现有逐行状态机；在 HAST 或 React 阶段再按源码猜测会丢失这些信息。

**被否方案**：继续把纯文本 HTML 容器整体作为行内内容（无法处理容器内部空行和段落）；在 HAST 阶段删除或补回 `<p>`（无法可靠区分标签行、来源区间与未闭合容器）。

**约束**：标签边界只对当前容器生效，不向嵌套容器继承；具体已知差异仍登记在[路线图](./roadmap.md#21-空行与段落规则的已知偏差)。
