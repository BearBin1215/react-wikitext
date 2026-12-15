# MediaWiki 皮肤与正文兼容性

本库渲染可独立挂载的正文。**保留一套默认正文结构，在宿主接入时验证皮肤兼容性。** 建议继续使用现代标题、正文目录和单份分类底栏，暂不增加按皮肤名称切换的 `skin` 选项。相同皮肤会随站点配置、扩展和视口改变输出。按名称选择 DOM 既无法确定实际行为，也会让服务端、Worker 和浏览器难以复用同一份[渲染快照](./architecture.md#两条输入路径)。

判断差异时先确定哪一层改变了阅读结果。五种皮肤都保留的段落边界、标题层级和跳转目标属于正文的验收范围。宿主负责页面标题、侧栏、编辑入口和移动端交互。皮肤样式或脚本使组件内容不可用时，需给出可验证的接入方式。

## 同一页面在五种皮肤中的 DOM

对照环境为中文 MediaWiki 1.43.11，使用核心 PHP 解析器、匿名阅读视图和现代标题，未启用 MobileFrontend。下表记录了 Chromium 启用脚本后的阅读页 DOM。正文范围为 `#mw-content-text .mw-parser-output`，页面标题 `#firstHeading` 在此范围之外。用以下输入可同时检查目录位置、同名标题的跳转目标、表格的父节点和分类栏。

```wikitext
甲__TOC__乙
== 章节 ==
=== 小节 ===
{| class="wikitable"
| 数据
|}
== 章节 ==
== 来源 ==
[[Category:示例]]
```

| `useskin` | 目录 | 章节编辑链接 | 分类和表格 |
| --- | --- | --- | --- |
| `vector-2022` | 正文保留 `meta[property="mw:PageProp/toc"]`。正文外的 `#vector-toc` 另有首段链接。 | 方括号内的链接用 `span` 包裹文字。 | 正文外有 `#catlinks`。默认保留表格的父节点。 |
| `vector` | 正文内的 `div#toc.toc`，含折叠控件与嵌套列表。 | 同 Vector 2022。 | 正文外有 `#catlinks`。 |
| `monobook` | 正文目录与 `vector` 相同。 | 方括号内的链接直接包含文字。 | 正文外有 `#catlinks`。 |
| `timeless` | 正文目录与 `vector` 相同。 | 同 MonoBook。 | 同时输出 `#catlinks` 和 `#catlinks-sidebar`。脚本给表格增加滚动容器。 |
| `minerva` | 包含同一正文目录。窄屏下样式会隐藏目录。 | 带图标的 `a[role=button]`，无方括号。 | 此配置下不输出分类栏。 |

五种皮肤的 `action=parse` 都能返回分类数据。完整页面如何展示这些数据取决于皮肤。[Timeless 的分类侧栏][timeless-cats]在 1360 像素宽时可见，390 像素宽时改为显示底栏，两套节点始终存在。[Minerva 的分类开关][minerva-cats]还受移动视图配置影响。启用 MobileFrontend 并将 `$wgMinervaShowCategories['base']` 设为 `true` 后，匿名移动视图也输出 `#catlinks`。本库只汇总一次分类，保留[实例前缀](./rendering.md#组件与实例隔离)，避免与站点分类栏重名。

## 目录出现的条件与位置

分别检查解析器的显示建议 `showtoc`、返回正文中的目录或标记，以及完整页面的导航。下表中的“正文目录”指正文 HTML 中的 `div.toc`，“外置目录”指同一页面中位于正文容器之外的 `#vector-toc`。两者是否可见还取决于 CSS。

| 输入 | `showtoc` | `vector-2022` 正文 | `vector-2022` 完整页面 | 其余四种皮肤 |
| --- | --- | --- | --- | --- |
| 一至三个标题，无指令 | `false` | 无标记 | 有外置目录 | 无目录 |
| 四个标题，无指令 | `true` | 有标记 | 有外置目录 | 首个标题前有正文目录 |
| 一个标题，含 `__TOC__` 或 `__FORCETOC__` | `true` | 有标记 | 有外置目录 | 在指定位置或首个标题前有正文目录 |
| 一个标题，`__NOTOC__` 与 `__TOC__` 或 `__FORCETOC__` 并用，顺序不限 | `true` | 有标记 | 有外置目录 | 在指定位置或首个标题前有正文目录 |
| 四个标题，仅含 `__NOTOC__` | `false` | 无标记 | 无目录 | 无目录 |
| `A__TOC__B`，没有标题 | `false` | 两段之间保留标记 | 无目录 | 两段之间无目录 |

[解析器][parser]保留章节数据并给出显示建议。[解析 API][api]根据皮肤设置决定是否[把标记替换成目录][inject]。`disabletoc=1` 可移除标记和正文目录，章节数据与 `showtoc` 仍可保留。[Vector 2022][vector-toc]从[页面章节数据][sections]生成导航，检查是否存在章节以及是否禁止显示。启用脚本后，1360 像素宽的页面把目录放在侧栏，390 像素宽时将同一目录移入页标题旁的下拉菜单。

对齐本库时用 `vector` 核对正文目录的位置，用全部皮肤核对[目录位置与段落分隔](./rendering.md#标题与目录)。多条指令的[优先级](./roadmap.md#目录指令的优先级)独立于皮肤布局。

### 宿主自建导航

- 仅需调整正文目录的生成阈值时，设置 `toc.minHeadings`。需要独立导航时，可用 `toc: false` 关闭内置目录，从[渲染快照](../../website/docs/zh/api/prepare.mdx#渲染快照)读取 `headings`。站点已有的侧栏不会自动收录新挂载的片段。
- `headings` 保存清洗后的逻辑标题。外置目录应与视图约定唯一且稳定的 `idPrefix`，按[片段编码规则](../../src/hast/anchors.ts)生成链接。例如前缀为 `preview-` 时，标题 `%41` 对应 DOM id `preview-%41` 和链接 `#preview-%2541`。标题没有 `id` 时仅显示文字。视图内的自定义组件可通过[实例映射](../../src/view/context.ts)转换标识和片段地址。
- `toc: false` 时仍有标题数据。仅凭 `headings` 无法区分作者使用了 `__NOTOC__`、标题数不足或宿主关闭了目录。若宿主需要把本库的目录原样移到正文外并遵守作者指令，建议先评估将显示决策与插入位置分开，在[最终整理](../../src/hast/finalize.ts)后提供可序列化的目录信息。届时需验证快照往返、插件增删标题、多实例跳转和 hydration。现有接口适用于由宿主自行决定显示条件的导航。

## 区分站点配置与皮肤行为

受测的五种皮肤都在 `skin.json` 中声明了 `supportsMwHeading: true`，因此标题结构随站点配置切换。这项能力[默认关闭][skin-defaults]。其他皮肤未声明支持时，[核心标题转换][headings]会强制使用旧结构。

| 对照条件 | 可观察的结果 | 对本库的影响 |
| --- | --- | --- |
| 同一皮肤切换 `$wgParserEnableLegacyHeadingDOM` | 普通 `== H ==` 在旧结构中为 `h2 > span.mw-headline#H`，编辑链接在 `h2` 内。现代结构为 `div.mw-heading > h2#H`，编辑链接与标题同级。 | 保留[现代标题](../../tests/render/headings.test.ts)，比较标题级别、主锚点、备用锚点和跳转。编辑控件由宿主提供。 |
| 现代结构下比较 `== H ==` 与 `<h2 class="custom">H</h2>` | 核心为前者添加容器，后者保留属性且没有容器。 | 本库[统一包装标题](../../src/hast/finalize.ts)。这会影响直接子元素选择器。修改前应评估现有样式和组件约定，无需按皮肤分支。 |
| 同一可用文件切换 `$wgParserEnableLegacyMediaDOM` | `[[File:Swatch.png\|thumb\|图]]` 在五种皮肤中都随[媒体配置][media]从 `figure` 和 `figcaption` 切换为 `div.thumb` 和 `div.thumbinner`。 | 保留现代媒体结构。核对真实图片时使用同一文件、尺寸、说明和替代文本。 |
| 固定 `useskin=minerva`，分别请求桌面和移动视图 | 仅缩窄视口不会重组章节。启用 MobileFrontend 后，`useformat=mobile` 会在服务端划分 `section`，为顶层章节添加 `.section-heading`，并为样例中的非首段图片生成延迟加载占位。保留 `useskin=vector-2022` 也能复现。 | [移动视图转换][mobile]包含[分节][mobile-sections]与[图片处理][mobile-images]。本库保留标题和媒体语义。需要折叠时由宿主管理展开状态、键盘操作及跳转后的可见性。 |

## 嵌入现有站点

### 目录样式

[专有界面入口](../../src/styles/components.css)将正文排版交给宿主。Vector 2022 [未启用正文目录的基础样式][vector-styles]，嵌入的目录仍可跳转，折叠标签没有可见文字。Minerva 在 390 像素宽时隐藏整个正文目录，在 1360 像素宽且启用脚本时，勾选复选框才显示列表。只检查 `.toc` 是否存在会漏掉这些差异。

[完整主题](../../src/styles/content.css)在 `.client-js .skin-minerva` 内沿用 [Minerva 勾选后展开目录的规则][minerva-toc]，同步切换按钮文字。在独立页面和其他皮肤下，勾选表示折叠。检查主题时要实际展开目录、点击第二个同名标题并核对焦点和跳转目标。

### 表格与脚本

[Timeless 的正文加载回调][timeless-js]会把 `div` 直属的非嵌套表格移入 `.content-table-wrapper > .content-table`。在 Vector 2022 下启用 `$wgVectorWrapTablesTemporary` 后，[表格脚本][vector-js]会为符合条件的 `.mw-parser-output > table.wikitable` 加上 `.noresize` 容器。该选项默认关闭。两种包装均在脚本执行后出现。

在 Timeless 中挂载 `== X ==\n{| class="wikitable"\n| x\n|}`，对包含视图的容器再次触发 `wikipage.content`，再把输入改为纯文本。脚本移动表格后，React 从原父节点删除表格时会报告 `removeChild` 错误。跳过这次通知或只通知相邻的非 React 区域，预览可正常更新。

[测试小工具](../../tests/consumer/mediawiki-preview/src/gadget.tsx)监听正文加载以建立挂载点。宿主应将会移动节点的增强脚本限定在 React 子树之外，包括 hydration 前的服务端 DOM。需要滚动容器时可由宿主组件渲染，避免脚本和 React 同时管理同一组子节点。

## 复核方法

1. 用 `action=query&meta=siteinfo&siprop=general%7Cskins%7Cextensions` 确认版本、语言、可用皮肤与扩展。固定页面名、用户身份、页面版本及标题配置。将[常规输入](../../tests/fixtures/mediawiki/cases.json)和[容器输入](../../tests/fixtures/mediawiki/html-containers.json)作为同站对照语料，保留各自的[原始录制环境](../../tests/fixtures/mediawiki/README.md)。
2. 向 `action=parse` 传入 `text`、`title`、`contentmodel=wikitext`、`prop=text|sections|tocdata|categories`、`disableeditsection=1` 和 `disablelimitreport=1`。只改变 `useskin`。另取一组保留编辑链接的结果，用于区分界面文字与标题文字。
3. 在独立测试站保存相同正文，通过 `index.php?title=SkinDemo&useskin=…` 打开阅读页。分别禁用和启用脚本，在宽窄两种视口检查 DOM、计算样式和实际跳转。对照移动扩展时另设 `useformat`，核对实际生效的皮肤。将 API 返回值直接插入现有页面无法复现完整页面的外置目录和脚本行为。
4. 在相同页面挂载[组件预览](../../tests/consumer/mediawiki-preview/README.md)，检查原页面和预览的链接是否分别指向各自的标题及脚注。修改正文后核对表格能否移除。若出现差异，分别关闭宿主脚本、皮肤样式和库主题，以定位影响因素。

在上述基础环境中，122 个仓库输入另加 52 个目录、标题、媒体及组合用例，共 174 个输入。关闭章节编辑链接后，36 个输入的正文 HTML 随皮肤变化。单独比较正文目录及其占位标记后，其余正文的元素层级、属性与非空文本一致。五种皮肤返回的章节、`showtoc` 和分类数据也一致。该结论限于这些输入和配置，不能外推到其他版本、Parsoid 或任意第三方皮肤。

[parser]: https://github.com/wikimedia/mediawiki/blob/1.43.11/includes/parser/Parser.php#L4507-L4542
[api]: https://github.com/wikimedia/mediawiki/blob/1.43.11/includes/api/ApiParse.php#L544-L559
[inject]: https://github.com/wikimedia/mediawiki/blob/1.43.11/includes/OutputTransform/Stages/HandleTOCMarkers.php#L31-L62
[sections]: https://github.com/wikimedia/mediawiki/blob/1.43.11/includes/skins/components/SkinComponentTableOfContents.php#L81-L97
[skin-defaults]: https://github.com/wikimedia/mediawiki/blob/1.43.11/includes/skins/Skin.php#L2439
[headings]: https://github.com/wikimedia/mediawiki/blob/1.43.11/includes/OutputTransform/Stages/HandleSectionLinks.php#L61-L137
[media]: https://github.com/wikimedia/mediawiki/blob/1.43.11/includes/parser/Parser.php#L5540
[vector-toc]: https://github.com/wikimedia/mediawiki-skins-Vector/blob/eb347a07307f3460b73dca3a5f83a52b492ec5f4/includes/SkinVector22.php#L350-L395
[vector-styles]: https://github.com/wikimedia/mediawiki-skins-Vector/blob/eb347a07307f3460b73dca3a5f83a52b492ec5f4/skin.json#L278-L293
[vector-js]: https://github.com/wikimedia/mediawiki-skins-Vector/blob/eb347a07307f3460b73dca3a5f83a52b492ec5f4/resources/skins.vector.js/tables.js#L1-L24
[timeless-cats]: https://github.com/wikimedia/mediawiki-skins-Timeless/blob/f2d6641d47da98ccca44d330a7ed1ab1382c0863/includes/TimelessTemplate.php#L982-L1027
[timeless-js]: https://github.com/wikimedia/mediawiki-skins-Timeless/blob/f2d6641d47da98ccca44d330a7ed1ab1382c0863/resources/main.js#L47-L52
[minerva-cats]: https://github.com/wikimedia/mediawiki-skins-MinervaNeue/blob/1a562f6304d35d43d5795543347021aa66bea898/includes/Skins/SkinMinerva.php#L717-L741
[minerva-toc]: https://github.com/wikimedia/mediawiki-skins-MinervaNeue/blob/1a562f6304d35d43d5795543347021aa66bea898/resources/skins.minerva.base.styles/content/toc.less#L1-L101
[mobile]: https://github.com/wikimedia/mediawiki-extensions-MobileFrontend/blob/98279e08e4c8faa1fd00578f44e4aa6cee29aa55/includes/ExtMobileFrontend.php#L107-L166
[mobile-sections]: https://github.com/wikimedia/mediawiki-extensions-MobileFrontend/blob/98279e08e4c8faa1fd00578f44e4aa6cee29aa55/includes/Transforms/MakeSectionsTransform.php#L103-L190
[mobile-images]: https://github.com/wikimedia/mediawiki-extensions-MobileFrontend/blob/98279e08e4c8faa1fd00578f44e4aa6cee29aa55/includes/Transforms/LazyImageTransform.php
