# 待对齐的 MediaWiki 渲染差异

本页只收录已支持语法中影响阅读或交互、且可由页面源码和现有配置确定的差异。优先处理会使 React 替换服务端节点、导致导航失效或改变正文归属的问题。涉及公开约定或站点数据的取舍见[兼容性路线图](./roadmap.md)。

## 复现条件

站点采用[常规用例](../../tests/fixtures/mediawiki/cases.json)指定的版本、语言和标题结构，启用 Cite、Poem 和 ParserFunctions。两端使用相同的源码和页名 `Demo`，保留行首空格及末尾换行。站点请求参数见[对照脚本](../skills/react-wikitext-parity/scripts/compare.mjs)，本库的裸锚点和站内链接配置见 [`MEDIAWIKI_COMPARE_OPTIONS`](../../tests/helpers/parse.ts)。

在 Chromium 中分别挂载站点正文和启用正文主题的 React 视图，检查可见文字、层级、编号及实际跳转，逐字符比较预格式化文本。旧式标题的锚点位于 `span.mw-headline`，本库的主锚点位于标题元素，验收时按跳转到的标题比较。

修复后将最小输入和对照输入加入相应测试，再移除本页条目。
