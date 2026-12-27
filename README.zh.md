# react-wikitext

[English](https://github.com/BearBin1215/react-wikitext/blob/main/README.md) | 简体中文 | [在线文档](https://react-wikitext.pages.dev/zh/)

用于渲染 wikitext 的 React 组件。

```text
parser → 源码语法树 → 强类型 wiki 语义 AST → HAST → React
```

调试时可设置 `retainSyntax: true`，将源码语法树保留在解析快照中。

## 特性

- **核心数据结构有类型约束**：解析快照、语义 AST、HAST 与渲染快照具有明确类型，并通过独立入口提供。它们可以单独检查、序列化和组合使用。
- **默认安全**：源码渲染使用 React 元素，不使用 `dangerouslySetInnerHTML`；最终清洗在所有插件之后执行。
- **不依赖外部服务**：运行时不依赖 Wikimedia、字体 CDN 或任何外部 API。
- **可注入解析器**：默认使用内置 TypeScript 解析器，也可以通过 `react-wikitext/ast` 的 `createWikitextParser` 注入自己的解析器实现。
- **可选模板展开**：解析前用宿主提供的模板表或获取回调展开受支持的模板与纯 wikitext 函数。
- **调试面板**：可选 `/devtools` 入口提供 `AstTree` 与 `NodeInspector`，用于检查解析快照或渲染快照。
- **按需加载**：库同时提供 ESM 与 CJS 产物、类型声明与子路径入口，宿主可以只加载需要的部分。

## 安装

```bash
pnpm add react-wikitext
```

React 是 peer dependency，要求 `>=18.2 <20`。页面样式需要显式引入一次：

```ts
import "react-wikitext/styles.css";
```

需要库主题的容器还需添加 `className="wikitext-theme"`。在 MediaWiki 站点中复用已有样式时，可以省略主题类和样式导入。

如需保留宿主正文样式，仅美化模板占位、画廊和错误等专有界面，改用 `react-wikitext/components.css` 并添加 `className="wikitext-ui"`。完整主题已包含这些规则，无需同时导入。两种入口都提供低特异性的默认规则，也支持通过 CSS `@import … layer(...)` 接入宿主层叠顺序，详见[样式与组件定制](./website/docs/zh/guide/customization.mdx)。

## 快速开始

根入口的 `Wikitext` 组件自行完成解析、准备与渲染，缺省使用默认解析器与默认配置：

```tsx
import { Wikitext } from "react-wikitext";
import "react-wikitext/styles.css";

const source = "== 示例 ==\n参见[[帮助|使用指南]]。";

export function Article() {
  return <Wikitext className="wikitext-theme" source={source} lang="zh-CN" />;
}
```

内部链接默认渲染为不可导航的文本。使用 `prepareOptions.resolveLink` 接入路由，使用 `prepareOptions.resolveImage` 提供文件地址。需要展开模板时，使用可选的[模板编译器](#模板展开)。各语法的默认输出见文档[快速开始](https://react-wikitext.pages.dev/zh/guide/quick-start)与[语法支持](https://react-wikitext.pages.dev/zh/guide/syntax-support)。

## 显式管线

需要服务端预准备、Worker 解析、缓存或自定义插件时，改用显式管线：解析 → 准备 → 视图。

```tsx
import { createWikiparser } from "react-wikitext/parse";
import { prepareWikitext } from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import "react-wikitext/styles.css";

const source = "== 示例 ==\n参见[[帮助|使用指南]]。";
const parser = createWikiparser();
const parsed = parser.parse(source, { pageName: "Example" });
const prepared = prepareWikitext(parsed);

export function Article() {
  return <WikitextView className="wikitext-theme" snapshot={prepared} lang="zh-CN" />;
}
```

准备好的文档可以序列化，因此准备阶段可以放在服务端或 Worker 中执行。见文档[工作原理](https://react-wikitext.pages.dev/zh/guide/concepts)与[服务端渲染](https://react-wikitext.pages.dev/zh/guide/server-rendering)。

## 模板展开

`createWikitextCompiler`（`react-wikitext/expand`）是解析前可选的编译阶段，使用宿主 provider 提供的源码展开受支持的模板与纯 wikitext 函数。它不执行 Lua、不读取站点状态，也不会自行发起网络请求。不调用它时，模板与解析器函数按占位渲染。见文档[模板展开](https://react-wikitext.pages.dev/zh/guide/templates)。

根入口 `Wikitext` 处理默认渲染流程；`/expand` 提供可选内容编译；`/worker`、`/preview` 与 `/devtools` 提供可选的执行、调度和检查工具。应用只需加载实际用到的子路径。

## 入口

| 子路径                | 用途                                                                                                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `react-wikitext`      | 源码组件 `Wikitext` 与视图组件 `WikitextView`                                                                                                                                 |
| `react-wikitext/view` | 只渲染已准备好的快照（不加载解析器）                                                                                                                                          |
| 其余子路径            | `/parse`、`/ast`、`/query`、`/hast`、`/expand`、`/preview`、`/worker`、`/unified`、`/configs`、`/devtools` 与样式文件，见[入口总览](https://react-wikitext.pages.dev/zh/api/) |

根入口是主入口。服务端预准备、Worker 解析或只做渲染的宿主应当使用 `react-wikitext/view`，这个入口不会加载默认解析器。`/unified` 提供固定顺序的插件集成，不提供完整 unified `Processor` 生命周期。各子路径的公共类型与导出见文档[入口](https://react-wikitext.pages.dev/zh/api/)。

## 安全

- 不执行 wikitext 中的 HTML 与脚本，外部内容一律按不可信源码处理。
- 语义插件、HAST 插件、handler 与 resolver 返回的数据会进入库的最终校验和清洗阶段。自定义 React 组件属于宿主代码，需要按可信代码审查。
- 库自身不发起网络请求；图片只有在宿主 resolver 返回并通过校验的地址才会加载。

完整规则见文档[安全模型](https://react-wikitext.pages.dev/zh/guide/security)。

## 文档

- [在线文档](https://react-wikitext.pages.dev/zh/)覆盖工作原理、支持范围、服务端渲染、自定义与故障排查。
- [English documentation](https://react-wikitext.pages.dev/)
- 文档源码位于 `website/`，本地预览使用 `pnpm docs:dev`。
- 文档站跟随主分支，可能包含尚未发布的变化；升级前请核对已安装版本的包元数据和[兼容性与升级说明](https://react-wikitext.pages.dev/zh/project/status)。
- 贡献指南见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 与 AI 协作

文档站随每次构建发布面向 LLM 的纯文本文件：

- [llms.txt](https://react-wikitext.pages.dev/zh/llms.txt)：索引文件，包含站内各页面的说明与链接
- [llms-full.txt](https://react-wikitext.pages.dev/zh/llms-full.txt)：合并了全部内容

引用单页时，在页面地址后追加 `.md` 即可获得该页的纯 Markdown 版本。英文站在 `/llms.txt` 与 `/llms-full.txt` 提供同样的文件。

## 许可证

本项目按 GPL-3.0-or-later 分发，第三方依赖的署名与许可文本见根目录的 `NOTICE` 与 `THIRD_PARTY_LICENSES`。
