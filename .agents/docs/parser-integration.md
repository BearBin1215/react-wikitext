# 解析器接入

文档类型：实现规范（Normative）

适用范围：`wikiparser-node@2.2.2` 浏览器包的加载、默认适配器、配置快照、源码语法树、range/属性重建、`retainSyntax`、预算与 oracle。

公开类型见[文档站 parse 页面](../../website/docs/zh/api/parse.mdx)；测试分工见[开发约定](./development.md)；未完成事项见[路线图](./roadmap.md)。

解析器精确锁定为 `wikiparser-node@2.2.2`，不提供兼容区间，也不支持多版本并存。升级时按本文第 8 节整体替换，并以 `tests/` 中的 oracle、range 与真实语料 fixture 作为回归基线。

## 1. 运行时事实

`wikiparser-node` 的 Node 版与浏览器版使用不同入口：

| 能力 | Node 完整版 | 浏览器 `bundle.min.js` | 浏览器 `bundle-lsp.min.js` |
| --- | --- | --- | --- |
| `Parser.parse()` | 有 | 有 | 有 |
| live token 遍历 | 有 | 有 | 有 |
| `buildLists()`（生成 `list-range`） | 有 | 有（`list-range` 分支被裁掉） | 有 |
| `getRelativeIndex()` / `getAbsoluteIndex()` | 有 | 有 | 有 |
| `json()`（含 range） | 有 | 方法存在，返回 `undefined` | 有 |
| `lint()` | 有 | 方法存在，返回 `undefined` | 有 |
| `toHtml()` | 有 | 无 | 无 |
| `querySelectorAll()` | 有 | 无 | 有 |
| 属性读取 | 完整 | 大多数 token 没有 `getAttr` | 类似 |
| 浏览器可用 | 否（依赖 fs/path 等） | 是 | 是 |

结论：

- 浏览器运行时使用 `bundle.min.js` 的 `parse()`、token 遍历与 `getRelativeIndex()`。
- 不依赖 `json()`、`lint()`、`toHtml()`、`buildLists()`、`querySelectorAll()`、`getAttr()`。
- 最小包可读取相对/绝对位置，但不能直接序列化带 range 的整树；适配器结合文本顺序与相对位置构造区间，属性从 `*-attr` 子 token 提取。
- 最小包默认 `Parser.viewOnly === true`，位置计算可缓存兄弟偏移；适配器不修改这项共享状态。
- Node 完整版只作为开发期 oracle，不进入运行时。
- parser 会把 CRLF 归一化为 LF，坐标处理见 §3。

## 2. 加载方式

浏览器包是 IIFE，加载后赋值给 `globalThis.Parser`，没有 ESM export。上游 `package.json` 声明 `"sideEffects": false`，因此打包器会认为它“没有可用导出、也没有副作用”。副作用导入、`void NS` 或只读取命名空间属性都不能保证模块执行。

当前实现位于 `src/parse/loadParser.ts`：

```ts
import * as ParserBundle from "wikiparser-node/bundle/bundle.min.js";
import { WikitextParseError } from "../ast/errors";

// 包声明了 sideEffects:false，bundle 又没有 ESM 导出，`void` 不足以阻止打包器移除模块。
// 因此在模块加载时读取一次全局对象，确保 IIFE 得到执行。
const parserBundleKeys = Object.keys(ParserBundle as Record<string, unknown>).length;

const capturedParser = (globalThis as { Parser?: UpstreamParser }).Parser;

export function getBrowserParser(): UpstreamParser {
  if (!capturedParser || typeof capturedParser.parse !== "function") {
    throw new WikitextParseError(
      "PARSER_UNAVAILABLE",
      "wikiparser-node browser bundle did not initialize globalThis.Parser " +
        `(namespace keys: ${parserBundleKeys}).`,
    );
  }
  return capturedParser;
}
```

约束：

- 模块只执行一次 IIFE；不要重复 import 或覆盖全局。
- 导入后立即捕获全局 Parser；宿主同时加载其他版本时可能互相覆盖，当前不支持并存。
- 不可用时抛 `WikitextParseError("PARSER_UNAVAILABLE")`，错误信息包含 bundle 命名空间键数量，便于定位打包器移除 IIFE。
- `wikiparser-node` 是运行时依赖；库构建把包及其深层导入保持 external，由 consumer 打包器负责加载。CJS 产物不会内联 IIFE。
- 不要改用副作用导入、`void` 读取、`?url` + `<script>` 或 `?raw` + `eval`；这些方案会引入 CSP、Worker 与打包器差异。
- Vite 8 会移除只被 `void` 读取的导入；必须保留对 bundle 命名空间的运行时读取（`Object.keys`），才能让打包器保留 IIFE。
- 只有 `src/parse/loadParser.ts` 加载默认 parser；`/ast`、`/hast`、`/unified`、`/view`、`/configs` 都不加载它。自定义 adapter 工厂位于 `src/parser/`，`/ast` 与 `/parse` 都从它导出，该模块本身不加载默认 parser。

## 3. 默认适配器与配置快照

浏览器 `parse` 签名：

```ts
Parser.parse(wikitext, include?, maxStage?, config?, page?)
```

默认适配器位于 `src/parse/adapter.ts`，核心调用：

```ts
const snapshot = normalizeConfig(config);
addParserFunctionAliases(snapshot);
const rootToken = getBrowserParser().parse(
  source,            // 已 LF 归一化
  false,             // include = false
  PARSE_MAX_STAGE,   // 11，固定值；见 §3 的阶段说明
  snapshot,
  context.pageName,
);
return buildSyntaxTree(rootToken, source, context.limits);
```

职责划分：

- `createWikitextParser(adapter, options)`：源码归一化、预算合并、语法树校验、语义 AST 构建、诊断整理、schema/meta 输出。它不依赖默认 IIFE；调用 adapter 时通过 `context.limits` 提供有效的 `maxSyntaxNodes` 与 `maxDepth`。
- 默认上游适配器由 `createWikiparser` 内部创建；配置在创建时执行内部 `normalizeConfig` 并深拷贝快照。适配器本身不是公共导出。
- `createWikiparser({ config, defaults })`：组合默认适配器与通用 parser。
- `parseWikitext(source, options)`：使用默认配置的共享默认 parser，作为简洁入口。

关键点：

- **必须先做 LF 归一化**：parser 内部会把 CRLF 归一化，但 token `toString()` 不含 `\r`；用原源码反查 range 会整体错位。
- 解析阶段固定为 `11`。2.x 浏览器包默认 `12`，但阶段 12 是 `list-range`：Node 版在 `maxStage > MAX_STAGE(11)` 时调用 `buildLists()` 包装 `;`/`:` 定义列表范围，浏览器最小包没有该 token。传 11 让浏览器语法树与 Node oracle 保持一致；升级后若改成 12，range 与样本语料测试会同时失败。
- 上游 `config/*.json` 没有 `excludes` 字段，而 `excludes` 是解析期的内部数组。2.x 的 `Parser.parse` 会先调用 `Parser.getConfig(config)`：配置里带 `excludes` 时直接返回 `{...config, excludes: []}` 并跳过归一化。`normalizeConfig` 始终补 `excludes: []`，使 2.x 走这条短路分支，保持与 1.x 相同的解析行为（不注入 `translate` 魔法字、不做 BCP47 `variants` 归一化）。不要删除这个补丁，否则同一份解析器配置会被上游改写。
- 上游默认配置缺少部分 `#函数` 别名；默认适配器在配置快照中补齐 `#urlencode`、`#lc`、`#uc`、`#lcfirst`、`#ucfirst`、`#padleft`、`#padright`，只改快照，不改写共享配置。
- 不按数组字段混合合并站点配置；调用方传入 config 时整体深拷贝使用。
- 库公开 `MEDIAWIKI_CONFIG`，来源是 `wikiparser-node@2.2.2` 的 `config/default.json` 快照；原始上游配置 JSON 不单独导出，来源记录在源码注释中。
- 最小配置不作为公共导出；测试与 playground 直接读取上游 `wikiparser-node/config/minimum.json`。在它下面 ref/gallery/图片参数会退化，相关测试会显式覆盖这种差异。
- `pageName` 用于页面上下文（如 `{{PAGENAME}}`）；库不擅自造页面名。
- 同一份源码配不同 config 或 pageName 可能产生不同 AST；它们属于解析输入。
- 更换配置时创建新的 parser，避免每次解析隐式修改共享配置。

`normalizeConfig` 是内部实现，核心逻辑：

```ts
const cloned = structuredClone(config);
if (!Array.isArray(cloned.excludes)) {
  cloned.excludes = [];
}
normalizeDoubleUnderscore(cloned);
```

`normalizeDoubleUnderscore` 在数组形式为空时，从映射表补齐 `doubleUnderscore` 的键。

最小校验覆盖浏览器 parse 必需字段：对象、`html` 三数组元组、`parserFunction` 四元组、`doubleUnderscore` 四元组且后两项为对象、`namespaces`/`nsid`/`img` 为对象、`ext` 为数组。缺失时抛 `WikitextParseError("INVALID_CONFIG")`。不做完整 schema 校验；config 是可信输入，完整校验成本高且容易与上游变化耦合。

## 4. 源码语法树、range 与属性

### 4.1 节点结构

适配器把上游 token 转换为本包定义的普通对象：

```ts
interface WikitextSyntaxNode {
  readonly id: string;                       // 路径式标识，根为 "0"
  readonly type: string;                     // 上游 token type，缺失时为 "text"
  readonly range: WikitextRange;             // [start, end)，基于 LF 源码
  readonly position: WikitextPosition;       // 由 range 计算的 unist 1 基行列
  readonly props: Readonly<Record<string, WikitextPrimitive>>;
  readonly attributes: readonly WikitextSyntaxAttribute[];
  readonly children: readonly WikitextSyntaxNode[];
}
```

`props` 只复制白名单标量：

```text
name, data, level, bold, italic, anon, modifier,
closed, closing, selfClosing, subtype, extension
```

不复制 `parent`、`config`、内部缓存字段。`childNodes` 缺失表示叶子节点。`id` 采用 `0`、`0.0`、`0.0.1` 这样的路径；只有开启 `retainSyntax` 时才进入公共快照。

### 4.2 关键 token 事实

- HTML 是扁平的 `html` 开/闭 token，`closing` 可读；不要假设它有嵌套子内容。
- 页面视图模式下，`include` token 包含整个 `<includeonly>` 区域；`noinclude` token 只包含一个 `<noinclude>` 或 `<onlyinclude>` 开/闭标签，正文仍是普通兄弟节点。语义处理见[渲染规范 §3.7](./rendering-spec.md#37-页面视图中的-include-标签)。
- 表格表头在缺少 `|-` 时以 `td[subtype=th]` 直接作为 `table` 的子节点；`caption` 是 `td[subtype=caption]`。
- 列表标记 `list` / `dd` 的文本带尾随空格，正文是兄弟节点。
- 一个 text token 可以跨多个段落；拆分在语义归一化阶段完成，不在语法树层拆。
- `#REDIRECT` 只有位于第一行才是 `redirect`。
- `image-parameter` 通过 `name` 标识参数，子节点是否包含名称与 `=` 取决于配置及参数识别结果。最小配置可能把 `link=` 当作 caption 文本，后接独立的外链 token；不能统一跳过等号。
- 语法标记 token（`table-syntax`、`*-attr-dirty`、`heading-trail`、`quote`、`list` 等）保留在语法树；语义归一化按需跳过或消费。

### 4.3 Range 重建

实现位于 `src/parse/buildSyntax.ts`：

- 根区间固定为 `[0, source.length)`；子文本在父循环中读取一次，直接传给递归构造与定位。
- 普通非空子节点从上次 cursor 开始按 `indexOf(childText, cursor)` 定位；找不到时使用 cursor。顺序查找避免重复文本误配到前面的兄弟。
- 空子节点，以及 `include`、`ext`、`image-parameter` 的所有子节点，使用 `parent.getRelativeIndex(index)` 加父起点计算起点，终点为起点加子文本长度。相对位置包含不可见的分隔符与标签间隔，空参数/默认值/链接标签不需要手写锚点，include 和扩展标签内容也不会匹配到开标签中的同名字符或分隔符。
- 同一父节点首次需要相对位置且有多个子节点时，先查询末位子节点，预热兄弟偏移缓存，再查询当前子节点；每个父节点只预热一次。逐个正向查询而不预热，可能反复扫描先前兄弟。
- 每个子节点构造后更新 cursor，包括空节点。位置通过同一份 LF 源码行索引计算；属性区间仍从 token 到 range 的映射取得。

不对每个节点调用 `getAbsoluteIndex()`，也不依赖私有 padding 或 `getGaps()`。正确性由 `tests/oracle/range.test.ts` 和样本语料在默认、minimum、zhwiki 配置下对照 Node `json()` 验证；空节点锚点、include 与文件参数另有独立坐标断言。`[[|x]]` 在完整包与最小包中会产生不同结构，使用浏览器行为断言，不纳入整树同构对照。

### 4.4 属性提取

浏览器包大多数 token 没有 `getAttr()`，但 `html-attrs` / `table-attrs` / `ext-attrs` 的子 token 结构稳定：

```text
*-attrs
  ├─ *-attr (name="class")
  │    ├─ attr-key   -> "class"
  │    └─ attr-value -> "wikitable"（布尔属性为空）
  └─ *-attr-dirty（空白）
```

提取规则：`name` 取 `*-attr` 的 `name` 并转小写；`value` 取 `attr-value` 文本并做一次实体解码，缺少值时记为 `null`；`range` 取属性 token 的 range，缺失时回退到父节点。提取阶段不做安全判断，白名单在 HAST 阶段执行。

### 4.5 文本与实体

- `getSourceText(snapshot, node)` 返回 `origin` 所属文本源（`sourceId`）的切片；页面节点的来源是归一化 LF，模板节点指向模板原文或有效正文。
- text token 的 `data` 保留原始实体；语义归一化时用 `entities` 的 `decodeHTML` 解码一次。后续阶段不解码。
- 不在文本组件里把 `\n` 转 `<br>`；单换行折叠为空格，空行切段。
- nowiki/pre 中的实体同样解码，但不解析其中的 wiki 标记。
- 行首空格在语法树中仍是普通 text token；语义归一化生成 `preformatted`，见[渲染规范](./rendering-spec.md#31-段落与文本)。跨行注释/模板的边界见[路线图](./roadmap.md#21-空行与段落规则的已知偏差)。

## 5. `retainSyntax`

- 默认关闭；`WikitextParsedSnapshot.syntax` 不出现，`meta.syntaxSchemaVersion` 不出现。
- 开启时保留完整源码语法树，供 playground 语法树、节点属性查看和 oracle 使用。
- 即使不保留语法树，语义节点仍通过 `origin`（`sourceId` + span，可选 `syntaxId`）保存来源；`getSourcePosition`、`getSourceText` 与 `locateRenderedNode` 都不读取语法树，因此该选项不能用来获得源码坐标。
- playground 始终开启 `retainSyntax`，因为语法树面板可随时切换；普通渲染路径不需要。
- 语法树不写入语义虚拟节点；段落、列表项、表格行等结构只存在于语义 AST。
- `/expand` 内部通过 parser 的 `compile` 构建语法以读取模板、参数与函数结构，最终快照仍按调用方的 `retainSyntax` 决定是否公开语法树。

## 6. 预算

解析预算由 `WikitextParseOptions` 提供，默认值与公开语义见[文档站 parse 页面](../../website/docs/zh/api/parse.mdx)。检查点：

- `maxSourceLength`：LF 归一化后、调用 adapter 前。
- `maxSyntaxNodes`、`maxDepth`：传入 adapter 构造；adapter 返回后再次校验。
- `maxSemanticNodes`：语义 AST 构建并分配 id 后检查。

有效值按优先级合并：单次解析选项覆盖创建时 `defaults`，`defaults` 覆盖共享默认值。这些预算都必须是正的安全整数；`0`、负数、小数、超出安全整数范围与非有限值统一抛 `INVALID_CONFIG`。工厂把 `maxSyntaxNodes` 与 `maxDepth` 作为独立对象传给 `context.limits`；默认适配器转交 `buildSyntaxTree`，在计数或深度超限时停止后续构造。构造器未收到预算时使用共享默认值。工厂随后仍校验返回树的结构、range 与预算；忽略 `limits` 的自定义 adapter 继续可用，但返回超预算树仍会被拒绝。超限统一抛 `WikitextParseError("SOURCE_TOO_COMPLEX")` 或 `SOURCE_TOO_LONG`。`parser.resolveOptions()` 与快照的 `meta.limits` 暴露同一份生效值。

上游 token 解析会先同步完成，传入构造预算只能提前停止本包语法树构造，不能取消上游解析；调高预算也不表示支持任意深度。准备阶段对插件处理后的工作树再次执行固定预算（值与语义见[文档站 prepare 页面](../../website/docs/zh/api/prepare.mdx)）；恢复渲染快照使用独立的固定 HAST 预算。同步解析无法中途取消；调用方需要 Worker、缓存或降低上限。

## 7. Oracle 与回归

Node 完整版只用于测试，提供 `json()` 原生 range 和 `toHtml()`：

- range oracle 将浏览器语法树与 `Parser.parse(...).json()` 逐节点比较数量、路径、type/range，并对条目样本做同样对比；Node 文本节点缺少 type 时按 `text` 比较。
- `toHtml` oracle 只选择结构稳定的 fixture（引号、简单段落、基础链接）比较标签序列与文本；表格/列表不以 `toHtml` 为规范真值。
- 少量渲染回归直接与 [MediaWiki 录制结果](../../tests/fixtures/mediawiki/README.md) 离线比较；`toHtml` 用于检查 parser 升级时的输出变化。同一输入优先用 MediaWiki 结果验证渲染行为。
- oracle 不进入运行时，也不作为语义树设计的唯一真值；未知降级与占位行为由渲染规范定义。

运行时不得依赖完整版或 `toHtml()`；静态依赖测试检查解析层没有调用 Node-only API。

具体测试文件、样本维护与运行方式见[开发约定](./development.md)。

## 8. 版本升级清单

`wikiparser-node` 精确锁定 `2.2.2`；升级时逐项检查：

1. `npm pack` 检查浏览器 bundle 名称、文件是否存在、大小是否突变。
2. 检查 `package.json` 的 `sideEffects`、`browser`、深层路径是否变化。
3. 检查浏览器 bundle 提供的全局名是否仍为 `Parser`，以及 `Object.keys` 锚点是否仍能保留 IIFE。
4. 检查 `Parser.parse` 签名、默认 maxStage、阶段表与 config 必需字段是否变化；2.x 起 `maxStage` 还接受阶段名，默认值从 11 变为 12。
5. 检查 token 类型、props 白名单、`toString()`、`getRelativeIndex(index)` 的浏览器可用性与行为；确认最小包仍默认开启 `viewOnly` 缓存，末位查询仍能预热兄弟偏移。
6. 检查 HTML/表格/扩展属性子 token 结构是否变化（`*-attr`、`attr-value`、`closing`、`image-parameter`）。
7. 检查文本归一化行为（CRLF、实体、换行、NUL/DEL 删除）是否变化；运行 CRLF fixture。NUL/DEL 映射尚未支持，见路线图。
8. 运行全部 range fixture，与 Node 版原生 range 对比。
9. 运行渲染 fixture、pipeline/unified 测试与 playground e2e；更新 HTML 配对/表格隐式行 fixture。
10. 构建生产 consumer 并运行 `pnpm test:consumer:browser`，确认 Vite/webpack 的页面与 Worker 在压缩产物中仍能解析；只检查字符串不足以证明 parser 可用。
11. 检查 Node 版 `toHtml` oracle 输出是否变化；不要用它覆盖表格语义。
12. 更新 `MEDIAWIKI_CONFIG` 快照、`PARSER_VERSION`、`NOTICE` 与 `THIRD_PARTY_LICENSES`。
13. 启动 playground 并运行 e2e，确认 parser 在开发态可用。
14. 运行 `pnpm bench`，在相同环境对比 `syntax-convert` 与 parse/prepare/render/expand；独立转换每次使用新 token 树，重点检查宽列表、宽链接与大量空参数的兄弟定位成本。数值变化记录到摘要，不作为唯一升级门槛。
15. 任何一步失败都应先回退版本；差异未查清时不要升级。

运行检查时使用 `package.json` 中的脚本与 [CONTRIBUTING](../../CONTRIBUTING.md) 的提交前清单；边界由静态导入检查、入口隔离测试、consumer 隔离脚本与生产浏览器用例覆盖。

## 9. 许可证

`wikiparser-node` 为 GPL-3.0-or-later；本项目随之为 GPL-3.0-or-later。上游通过 npm 依赖引入，不把上游代码复制进仓库，也不改写 IIFE。完整合规信息见[开发约定](./development.md)与 `THIRD_PARTY_LICENSES`。
