# react-wikitext

[English](https://github.com/BearBin1215/react-wikitext/blob/main/README.md) | 简体中文 | [在线文档](https://react-wikitext.pages.dev/zh/)

在 React 应用中渲染 MediaWiki 风格的 wikitext。你可以直接显示源码，也可以单独解析、查询语义树，或在服务端准备渲染快照。内置 TypeScript 解析器支持自定义站点配置，运行时无需连接 Wikimedia 或其他外部服务。

## 安装

```bash
pnpm add react-wikitext
```

React 是必需的 peer 依赖，版本范围为 `>=18.2 <20`。安装与服务端运行需要 Node `^22.13 || >=24.11`。

## 快速开始

```tsx
import { Wikitext } from "react-wikitext";
import "react-wikitext/styles.css";

const source = "== 示例 ==\n参见[[帮助|使用指南]]。";

export function Article() {
  return <Wikitext className="wikitext-theme" source={source} lang="zh-CN" />;
}
```

在应用入口引入一次 `styles.css`，用 `wikitext-theme` 启用完整主题。若要保留宿主正文样式，可改用 `components.css` 与 `wikitext-ui`。详见[样式与组件定制](https://react-wikitext.pages.dev/zh/guide/customization)。

页内片段默认可跳转。跨页内链和图片需要通过 `prepareOptions.resolveLink` 与 `prepareOptions.resolveImage` 提供地址。各语法的默认输出见[语法支持](https://react-wikitext.pages.dev/zh/guide/syntax-support)。

## 显式管线

需要在服务端准备快照、在 Worker 中解析、缓存结果或接入插件时，可以分别调用解析、准备和视图接口。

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

客户端只展示已准备的快照时，从 `react-wikitext/view` 导入 `WikitextView` 即可避免加载解析器。快照包含页面与模板源码，传输前请确认读者有权查看。详见[服务端渲染](https://react-wikitext.pages.dev/zh/guide/server-rendering)。

## 模板展开

默认情况下，模板与解析器函数显示为占位。需要展开时，使用 `react-wikitext/expand` 的 `createWikitextCompiler`，通过模板表或获取回调提供模板源码。编译器支持部分纯 wikitext 函数，不执行 Lua。将编译结果的 `snapshot` 直接传给 `prepareWikitext`。详见[模板展开](https://react-wikitext.pages.dev/zh/guide/templates)。

## 入口

同一个 npm 包提供 ESM、CJS 与类型声明。单独解析和查询时可组合 `/parse` 与 `/query`，接入自定义解析器时可从 `/ast` 导入 `createWikitextParser`。其他入口、依赖和用途见[入口总览](https://react-wikitext.pages.dev/zh/api/)。

## 安全

- 不执行 wikitext 中的 HTML 与脚本，外部内容一律按不可信源码处理。
- 语义插件、HAST 插件、handler 与 resolver 返回的数据会进入库的最终校验和清洗阶段。自定义 React 组件属于宿主代码，需要按可信代码审查。
- 图片默认不加载。源码 HTML 图片与插件图片需分别授权。

完整规则见文档[安全模型](https://react-wikitext.pages.dev/zh/guide/security)。

## 文档

- 文档站跟随主分支，可能包含尚未发布的变化；升级前请核对已安装版本的包元数据和[兼容性与升级说明](https://react-wikitext.pages.dev/zh/project/status)。
- 参与开发请参阅[贡献指南](https://github.com/BearBin1215/react-wikitext/blob/main/CONTRIBUTING.md)。
- [llms.txt](https://react-wikitext.pages.dev/zh/llms.txt) 提供中文页面索引，[llms-full.txt](https://react-wikitext.pages.dev/zh/llms-full.txt) 提供全文。在单页地址后追加 `.md` 可获取其 Markdown 文本。

## 许可证

本项目按 GPL-3.0-or-later 分发，第三方依赖的署名与许可文本见根目录的 `NOTICE` 与 `THIRD_PARTY_LICENSES`。
