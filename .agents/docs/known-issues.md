# 已知问题

已通过站点对照确认的显示与交互问题见[待对齐的 MediaWiki 渲染差异](./mediawiki-differences.md)。设计差异和需要产品决策的事项见[MediaWiki 兼容性路线图](./roadmap.md)。

## 深层动态模板名称的累计长度

用 `createWikiparser().compile(source)` 编译下例。沿语法树累加所有 `template` 节点的 `props.name.length`，400 层时 12,800 个源码字符会产生 4,562,600 个名称字符。字符数描述序列化前的字段总长度，不能直接折算为进程内存。

```ts
const depth = 400;
const source = "{{A ".repeat(depth) + "x ".repeat(5000) + " }}".repeat(depth);
```

[标题规范化](../../src/parse/native/title.ts)保留每层完整名称。外层名称包含所有内层调用，长文本会被重复处理和序列化。节点数和源码长度预算无法单独约束这部分开销。宿主可按实际嵌套需求收紧 `maxDepth`。

调整前需确定动态名称的语法字段、[语义模板名](../../src/normalize/inline.ts)与快照兼容约定。验收时逐步增加深度和内层文本长度，检查编译耗时、可序列化数据体积、动态求值结果、未展开模板的显示及源码定位。
