# 在 MediaWiki 皮肤中验证组件样式

本示例将即时预览挂载到测试页的 `.mw-parser-output` 内。预览只引入 `react-wikitext/components.css` 并启用 `wikitext-ui`，用于检查站点正文排版与库专有界面能否同时生效。

## 构建和加载

在仓库根目录执行以下命令。第一步构建库，第二步经包的公开入口构建[测试小工具](./src/gadget.tsx)。

```sh
pnpm build
pnpm exec vite build --config tests/consumer/mediawiki-preview/vite.config.ts
```

将 `tests/consumer/mediawiki-preview/dist/` 下的 `gadget.js` 和 `gadget.css` 放到本地测试站点脚本目录下的 `resources/react-wikitext-preview/`。在测试用户的 `common.js` 中加入以下加载代码。

```js
if (mw.config.get("wgPageName") === "WikitextPreviewTest") {
  var base = mw.config.get("wgScriptPath") + "/resources/react-wikitext-preview";
  mw.loader.load(base + "/gadget.css", "text/css");
  mw.loader.load(base + "/gadget.js");
}
```

## 验收

1. 访问含有正文容器的 `WikitextPreviewTest` 页面。编辑器和预览应出现在正文开头。重复调用挂载逻辑时仍应只有一个挂载点。更换测试页时，同步修改加载条件和小工具中的 `PAGE_NAME`。
2. 修改输入，确认状态由等待更新变为已同步。比较预览与站点正文的段落、标题、列表、表格和链接，确认它们仍沿用皮肤样式。
3. 检查模板和缺少图片地址时的占位内容。[宿主样式](./src/gadget.css)应能将模板占位的圆角覆盖为直角，且不改变预览区外的正文。

## 跨皮肤检查

在阅读页 URL 中分别指定 `useskin=vector-2022`、`vector`、`monobook`、`timeless`、`minerva`。确认页面实际采用了指定皮肤。将以下内容同时用于原页面和预览，检查同名标题、目录、脚注和分类是否相互干扰。

```wikitext
__TOC__
== 章节 ==
正文。<ref>注释</ref>
{| class="wikitable"
| 数据
|}
== 章节 ==
<references/>
[[Category:示例]]
```

- 在宽屏和窄屏分别检查目录是否可见、链接是否可达。预览中的第二个条目应跳到预览内的第二个标题。站点侧栏仅列出原页面的章节。只加载 `components.css` 时，目录外观与折叠能力取决于皮肤。对照完整主题时另行加载 `styles.css` 并使用 `wikitext-theme`。
- 将输入替换为纯文本，确认旧表格消失、预览正常更新。不要对已挂载的 React 子树重新广播 `wikipage.content`。Timeless 等皮肤的脚本可能移动表格，导致下一次更新失败。复现条件和对照方法见[嵌入现有站点](../../../.agents/docs/mediawiki-skins.md#嵌入现有站点)。

本例使用源码组件和本地防抖。公共 Worker 预览协议由[生产环境测试](../browser/consumer.spec.ts)另行验证。
