# 已知问题

已通过站点对照确认的显示与交互问题见[待对齐的 MediaWiki 渲染差异](./mediawiki-differences.md)。处理顺序与需要决策的事项见[项目路线图](./roadmap.md)。

## 深层树的节点编号

用 `createWikiparser().compile(source)` 编译以下只有静态名称的调用，遍历 `syntax` 并累加每个节点的 `id.length`。深度为 75、150、300 时，编号总长度分别为 102,904、408,304、1,626,604 个 UTF-16 码元。最后一组的源码长度仅为 1,801，共 1,802 个语法节点。

```ts
const depth = 300;
const source = "{{T|".repeat(depth) + "a" + "}}".repeat(depth);
```

[扫描器](../../src/parse/native/scan.ts)与[语义编号](../../src/ast/ids.ts)都把祖先路径写入子节点。关闭 `retainSyntax` 可以减少最终快照的字段，无法消除编译期间的路径构造和语义树中的路径。分别测量两棵树，核对插件重排后的引用、语法关联、片段查询与选中恢复。编号应在各自树内唯一，不依赖另一棵树的编号。

## 深层动态模板名称的累计长度

用 `createWikiparser().compile(source)` 编译下例。沿语法树累加所有 `template` 节点的 `props.name.length`，400 层时 12,800 个源码字符会产生 4,562,600 个名称字符。字符数描述序列化前的字段总长度，不能直接折算为进程内存。

```ts
const depth = 400;
const source = "{{A ".repeat(depth) + "x ".repeat(5000) + " }}".repeat(depth);
```

[标题规范化](../../src/parse/native/title.ts)保留每层完整名称。外层名称包含所有内层调用，长文本会被重复处理和序列化。节点数和源码长度预算无法单独约束这部分开销。宿主可按实际嵌套需求收紧 `maxDepth`。

调整前需确定动态名称的语法字段、[语义模板名](../../src/normalize/inline.ts)与快照兼容约定。验收时逐步增加深度和内层文本长度，检查编译耗时、可序列化数据体积、动态求值结果、未展开模板的显示及源码定位。

## 展开函数的临时分配

将 `maxExpandedLength` 设为 64，分别编译 `{{padleft:x|256|y}}` 和 `{{#replace:aaaa|a|` 后接 32 个 `b` 和 `}}` 的调用。[填充与替换](../../src/expand/functions.ts)先构造完整字符串，[求值器](../../src/expand/evaluate.ts)随后才累计输出长度。即使最终拒绝输出，临时分配也可能大于预算。

验收时记录实际生成的字符数，确认在构造超额结果之前停止。分别检查码点长度和 UTF-16 输出额度、未选分支、保留原调用以及严格模式下的错误。用小预算即可复现，无需生成巨大字符串。

## 大小写敏感站点的自链接

使用 `createMediaWikiConfig({ capitalLinks: false })` 创建解析器配置，将 `pageName` 设为 `Demo`，解析 `[[Demo]] [[demo]] [[%64emo]]`。准备时记录 `resolveLink` 请求。三个目标都会显示为自链接，回调一次也不执行。

[标题显示函数](../../src/hast/links.ts)会将首字母大写，[自链接判断](../../src/hast/toHast.ts)用该结果比较页面身份，无法区分 `Demo` 与 `demo`。若站点区分大小写，只有第一个目标应为自链接。验收时核对后两个请求分别保留 `demo` 和 `%64emo`，并验证默认配置、带片段的目标及恢复快照。修复涉及[语义链接字段](../../src/ast/model.ts)与解析配置的传递方式。

## 同阶段重复注册插件时的选项共享

用同一个[处理器](../../src/unified/index.ts)注册 `useHast([report, { nested: { value: "initial" } }])`。让第一次 `run` 等待异步语义插件，再以 `{ nested: { value: "updated" } }` 重复注册 `report`。完成第二次运行后恢复第一次。两次 HAST 转换都读到 `updated`，第一次传入的选项对象也被改写。

处理器在运行开始时复制注册列表。[准备阶段](../../src/hast/prepare.ts)将列表交给 unified 时，同一工厂的普通对象选项会原地合并。并发使用前应完成注册，不同配置使用独立处理器与选项对象。

验收时，第一次运行应读到 `initial`，第二次读到 `updated`，宿主传入的选项保持原值。检查直接准备与处理器两条路径，保留同阶段合并和单次执行语义。插件参数可能含有函数、类实例等，不能要求所有选项都可结构化克隆。
