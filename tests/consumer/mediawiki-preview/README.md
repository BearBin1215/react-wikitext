# MediaWiki 即时预览消费示例

这个小工具用于本地验证 MediaWiki 小工具的接入方式。它使用 npm 包入口导入 React 渲染器和 components.css，把预览放在 MediaWiki 正文容器中，正文排版由站点皮肤提供。

## 构建

在仓库根目录执行：

~~~powershell
pnpm build
pnpm exec vite build --config tests/consumer/mediawiki-preview/vite.config.ts
~~~

构建会生成 dist/gadget.js 和 dist/gadget.css。将这两个文件放入 MediaWiki 的公开静态目录，然后在当前用户的 common.js 中按需加载：

~~~js
if (mw.config.get("wgPageName") === "WikitextPreviewTest") {
  var base = mw.config.get("wgScriptPath") + "/resources/react-wikitext-preview";
  mw.loader.load(base + "/gadget.css", "text/css");
  mw.loader.load(base + "/gadget.js");
}
~~~

示例页面标题为 WikitextPreviewTest。即时预览输出嵌在 .mw-parser-output 中，根节点只使用 wikitext-ui；组件主题通过 components.css 启用，段落、标题、列表、表格和链接继续使用站点样式。

小工具自身的编辑器样式使用 rw-live-preview-* 类。示例还用 .rw-live-preview__output .wikitext-template 覆盖库专有占位的圆角，以展示低特异性默认样式的覆盖方式。
