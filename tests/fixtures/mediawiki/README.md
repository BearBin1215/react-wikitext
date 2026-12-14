# MediaWiki 渲染对照

从仓库根目录运行 `pnpm test tests/oracle/mediawiki.test.tsx` 即可离线比较 React 视图和已保存的站点 HTML。日常验证无需启动 MediaWiki。

## 选择录制环境

两组输入共用 [expected/](./expected/)，用例名必须跨文件唯一。每个名字对应一个同名的 `.html` 文件。

- [常规用例](./cases.json)来自 MediaWiki 1.43.11 中文空站点，脚本路径为 `/w`。该组使用现代标题结构。
- [HTML 容器用例](./html-containers.json)来自 MediaWiki 1.48.0-wmf.8 英文环境，用于比较开闭标签所在行、内部段落和单元格缩进。

[录制脚本](./record.mjs)只读取 `cases.json`。更新常规用例时，在本地录制站点设置 `$wgParserEnableLegacyHeadingDOM = false`，确认版本和语言与清单一致，再执行以下命令。

```sh
pnpm oracle:mediawiki http://localhost:8080/w/api.php
```

脚本使用 `vector-2022` 皮肤请求 `action=parse`，移除外层正文容器，在所有请求成功后写入预期文件。录制会刷新整组输出。逐项审阅差异，删除输入时也要删除对应的 HTML。

`vector-2022` 将目录放在完整页面的正文之外，API 返回的目录标记不能用于比较 `div.toc`。对照正文目录时，另用 `useskin=vector` 请求同一输入，同时检查 `sections`、`showtoc` 和标记两侧的段落。保留现有录制皮肤，避免混合两种预期。详见[皮肤与正文兼容性](../../../.agents/docs/mediawiki-skins.md#目录出现的条件与位置)。

更新 HTML 容器用例需从清单注明的环境单独取得对应输出。无法复现该环境时，应保留原样本。来自其他版本或语言的输出需要独立标明来源，避免混入现有基线。

## 判断差异

[对照测试](../../oracle/mediawiki.test.tsx)直接挂载 React 视图，合并相邻文本节点，比较标签层级、兼容类名、文本和引用导航。段落与 `h2` 另查行内内容间的空格，`pre` 逐字符比较 `textContent`。名称以 `heading` 开头的用例还比较主锚点和备用锚点。

[结构比较](../../helpers/mediawikiDom.ts)会折叠空白，忽略 `wikitext-` 前缀类名和 `new`。服务端渲染后的预格式化空白、链接地址、实例前缀与属性需要在[渲染测试](../../render/)中单独验证。保留有意差异的依据见[兼容性路线图](../../../.agents/docs/roadmap.md)。
