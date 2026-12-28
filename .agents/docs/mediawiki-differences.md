# 待对齐的 MediaWiki 渲染差异

本页只收录已支持语法中影响阅读或交互、且可由页面源码和现有配置确定的差异。优先处理会使 React 替换服务端节点、导致导航失效或改变正文归属的问题。涉及公开约定或站点数据的取舍见[项目路线图](./roadmap.md)。

## 复现条件

站点采用[常规用例](../../tests/fixtures/mediawiki/cases.json)指定的版本、语言和标题结构，启用 Cite、Poem 和 ParserFunctions。两端使用相同的源码和页名 `Demo`，保留行首空格及末尾换行。站点请求参数见[对照脚本](../skills/react-wikitext-parity/scripts/compare.mjs)，本库的裸锚点和站内链接配置见 [`MEDIAWIKI_COMPARE_OPTIONS`](../../tests/helpers/parse.ts)。

在 Chromium 中分别挂载站点正文和启用正文主题的 React 视图，检查可见文字、层级、编号及实际跳转，逐字符比较预格式化文本。站点使用[现代标题结构](./mediawiki-skins.md#区分站点配置与皮肤行为)，按跳转到的标题核对锚点。

## 外链路径中的竖线

`https://e.test/path|abc` 和 `[[A__TOC__https://e.test/path|abc]]` 中，站点把路径中的竖线显示为 `%7C`，本库保留 `|`。两者的 `href` 属性也有同样的差异。在 Chromium 中使用本地 HTTP 地址复现时，两者均请求 `/path%7Cabc`。核对自动标签时需另查 `resolveLink` 的原始目标和源码范围，避免对已有百分号转义重复编码。

## 显式 HTML 格式的闭合位置

- `<b>y [[X|z</b>q]] r` 和 `<b>y [https://e.test z</b>q] r` 在站点只有 y、z 加粗，z、q 分别在两个指向同一目标的锚点中。本库将粗体延续到 r。反过来，`y [[X|<b>z]]q</b> r` 在站点的 z、q 都加粗，本库只有 z 加粗。协调显式标签与链接边界时，仍应保留单个语义链接和一次路由回调。
- `''x<i class=mark>y''z</i>t` 中，站点先闭合内层斜体，只有 y 带有 `mark` 类。本库分别配对撇号和显式标签，重建斜体时会把该类延续到 z。

## 引用定义与续文中的目录

- `<ref name="x">[[A__TOC__B]]</ref><ref follow="x">[[C__TOC__D]]</ref><references/>` 中，站点将两段合并后识别目录，保留指向 CD 的链接。本库分别解析定义和续文，两处链接都被切断。

## 内链与块级结构交叠

以下输入用 `\n` 表示一个换行。

- `xx [[A|x\n== y]] ==` 在站点形成段落和标题，x 与 y 都链接到 A。本库将等号保留在段落中。`== [[A|x ==\n== y ==\nz]]` 在站点有两个标题，本库把第二对标题标记当作标签文字。
- `{|\n| [[A|a\n{|\n| x\n|}\nb]]\n|}` 中，站点的链接包住 a、整张内表和 b。本库在可点击标签中按行内文字显示内表标记。
- `== [[Category:Cat|x ==\ny]]` 在站点留下空的 `h2`，本库保留分类并将开头的等号显示为段落文字。
