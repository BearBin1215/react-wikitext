# 待对齐的 MediaWiki 渲染差异

本页只收录已支持语法中影响阅读或交互、且可由页面源码和现有配置确定的差异。优先处理会使 React 替换服务端节点、导致导航失效或改变正文归属的问题。涉及公开约定或站点数据的取舍见[兼容性路线图](./roadmap.md)。

[诗歌](#诗歌)

## 复现条件

- **站点**使用中文 MediaWiki 1.43.11，启用 Cite、Poem 和 ParserFunctions。向本地 `api.php` 提交 `action=parse`、`title=Demo`、`contentmodel=wikitext`、`prop=text|sections` 和示例正文 `text`，关闭章节编辑链接与限制报告。通常使用 `vector-2022`，核对正文中的目录位置时使用 `vector`。
- **项目**使用默认 `createWikiparser()`，解析时传入 `pageName: "Demo"`。将 `prepareWikitext` 的结果交给 `WikitextView`，加载正文主题。比较裸锚点时指定 `headingIdStrategy: "mediawiki"`。普通内链需要可点击时，由 `resolveLink` 提供站内地址。
- **浏览器验证**使用 Chromium，分别挂载站点返回的正文和 React 视图。检查可见文字、层级、编号及实际跳转，预格式化文本逐字符比较。旧式标题的锚点在 `span.mw-headline` 上，项目的主锚点在标题元素上，两者按目标标题比较。示例中的 `\n` 表示换行，行首空格属于源码。

修复后将最小输入和对照输入加入相应测试，再移除本页条目。[站点录制说明](../../tests/fixtures/mediawiki/README.md)列出了更新现有基线所需的环境。原有结构比较会折叠空白，无法覆盖本页所有验收条件。

## 诗歌

### 引号格式和水平线后的换行

`<poem>''A\nB''</poem>` 在站点仅 `A` 为斜体，项目将 `B` 也设为斜体。三个单引号的粗体写法有相同差异。[扩展测试](../../tests/render/extensions.test.tsx)明确要求斜体跨行，与站点结果冲突。验收时同时检查换行两侧文字的格式和可见换行。

`<poem>----a\nb</poem>` 在站点的水平线后保留 `a` 与 `b` 之间的换行，项目将两个字符合并为 `ab`。检查[诗行处理](../../src/normalize/poem.ts)时，区分只有 `----` 的一行与横线后仍有正文的一行。

### 诗内的列表、表格和标题失去结构

- `<poem>* A\n* B</poem>` 和 `<poem>{|\n| a\n|}</poem>` 在站点分别生成列表和表格，项目直接显示标记。`<poem><div>x</div></poem>` 在项目中显示不支持的 HTML 节点。
- `<poem>A\n== H ==</poem>` 在站点的末行生成二级标题，项目显示字面量 `== H ==`。改为 `<poem>== H ==\ntext</poem>` 后，两端都显示字面量。标题能否成立取决于诗行换行处理后的位置。

对照[现有诗歌样本](../../tests/fixtures/mediawiki/cases.json)，保留普通诗行的换行、连续空行和行首冒号缩进。
