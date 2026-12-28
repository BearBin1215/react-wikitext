# 预览与验收台

公共预览接口面向嵌入式编辑场景，执行器返回可直接显示的渲染快照。仓库中的 playground 需要同时展示原始语义树和语法树，还要复用同一次解析结果比较不同的准备选项。两者需要传递的快照不同，因此分别维护调度和消息协议。

## 页面、版本与请求的对应关系

| 身份 | 作用范围 | 检查方法 |
| --- | --- | --- |
| 页面键 `input.key` | 同一逻辑页面的连续编辑 | 切换页面后，即使版本号相同，也应立即隐藏上一页的快照和错误。 |
| 内容版本 `input.revision` | 某一页的某次编辑 | 比较当前版本 `inputRevision` 和展示版本 `displayedRevision`。两者不同时，点击预览得到的源码位置仍属于旧版本。 |
| Hook 请求号 `requestId` | 一个 Hook 实例 | 重试可能沿用同一版本。只有当前请求的结果才能更新状态。 |
| 消息编号 `id` | 一个 Worker 通信实例 | 多个 Hook 可能同时发出各自的第一个请求，通信层需要独立分配编号。 |

[预览 Hook](../../src/react/preview/useWikitextPreview.ts)在 React 提交后调度执行。首次输入和切换页面立即调度，同页后续编辑防抖。手动执行仅跳过本次等待。服务端需要首屏结果时，由宿主提供与客户端一致的初始快照。

同页等待期间可以继续展示最近一次成功结果。重试失败时，界面可能同时显示错误和上一次成功的快照。验收时应让旧请求在新请求之后完成，并分别模拟成功和失败。还要检查同一次交互中先执行再取消、快速切页后返回、Strict Mode 重放以及卸载。参见[调度测试](../../tests/preview/scheduling.test.tsx)和[状态测试](../../tests/preview/preview.test.tsx)。

## Worker 两端的责任

宿主创建 Worker。多个预览共用同一个 Worker 时，应共享一份通信实例提供的执行器。主线程仅发送[协议](../../src/worker/protocol.ts)中定义的普通数据。解析器、模板提供方、插件和准备回调留在执行端。

1. [主线程通信层](../../src/react/preview/workerTransport.ts)登记等待中的请求，发送编译消息，并按消息编号匹配回复。结果经渲染快照恢复后交给 Hook。
2. [Worker 消息处理器](../../src/worker/handler.ts)复用宿主提供的编译器，在编译完成后检查取消状态，再同步准备并序列化渲染快照。库错误通过普通数据传递，调用方可检查错误码及来源范围。
3. 取消时，主线程先结束本地等待，再通知执行端。即使通知发送失败，已取消的请求也不能悬而未决。执行端可以中止异步等待。同步解析无法被信号抢占，硬中断需要终止并重建 Worker。

单次请求失败后应可重试。Worker 发生 `error` 或 `messageerror` 时，通信层结束全部等待并拒绝后续请求，宿主需要重建执行环境。释放通信实例会移除监听器，并在 Worker 提供 `terminate` 时调用它。单独解除 Worker 端的消息绑定会取消等待并停止回复，编译器的释放仍由宿主负责。

分别用[通信测试](../../tests/preview/workerTransport.test.ts)与[处理器测试](../../tests/preview/workerHandler.test.ts)验证取消、异常和释放，再用[生产环境测试](../../tests/consumer/browser/consumer.spec.ts)验证并发回复、取消及失败后的恢复。模板批次共享的取消规则见[模板展开](./expansion.md#来源版本缓存和取消)。

## 验收台与调试面板

[会话层](../../playground/src/session/usePlaygroundSession.ts)管理源码、场景、选项和选中状态。修改控件之前先判断它使哪一份结果失效。

| 变更 | 应重新执行的工作 |
| --- | --- |
| 源码、页面名、解析配置、预算或展开开关 | [调度解析](../../playground/src/parse/useParseScheduler.ts)。Worker 不可用时，主线程使用相同的[解析入口](../../playground/src/parse/runParse.ts)。 |
| 插件、站点回调、策略或文案 | 从当前解析快照[重新准备](../../playground/src/session/selectors.ts)。 |
| 组件映射、实例前缀或主题 | 更新[视图属性](../../playground/src/harness/viewProps.ts)或样式。 |
| 语义树与语法树切换 | 从保留了语法树的解析快照读取目标树。树和检查器使用公开的 [`/devtools`](../../website/docs/zh/api/devtools.mdx)。 |

同一页面更新后，[选中恢复](../../src/devtools/selection.ts)按树类别、节点类型和区间寻找匹配项。位置接近只能帮助恢复界面状态，无法证明两次编辑中的节点具有相同身份。涉及模板展开时需区分原文、展开结果及失败尝试，见[源码定位](./snapshots.md)。

[场景预设](../../playground/src/catalog/sources.ts)决定控件和初始值。切换场景时仅重置[场景级选项](../../playground/src/state/options.ts)。复现链接中显式指定的值优先于预设，包括关闭组件和清空源码上限。新增选项时检查[会话持久化](../../playground/src/session/persistence.ts)与[复现导出](../../playground/src/harness/repro.ts)，验证重置后刷新仍能还原同一场景。

布局样式限定在 `.pg-*` 范围内。验收台可以读取共享测试语料，使用库功能时只能从公开入口导入。用[导入检查](../../tests/playground/imports.test.ts)验证依赖边界，用[浏览器用例](../../e2e/playground.spec.ts)验证交互。
