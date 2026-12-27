# MediaWiki 渲染对照

从仓库根目录运行 `pnpm test tests/oracle`，离线比较站点结果与本库输出。[请求测试](../../oracle/recording.test.ts)还会检查录制环境、按需取证和错误处理。

## 选择录制环境

两组输入共用 [expected/](./expected/)，用例名须跨组唯一。每个用例对应同名的 HTML 文件，指定[额外检查](#判断差异)时另有同名的 JSON 文件。

- [常规组](./cases.json)使用 MediaWiki 1.43.11 中文空站点、PHP 解析器和 `vector-2022` 皮肤。录制与离线回放均从清单读取页名 `Demo`。
- [HTML 容器组](./html-containers.json)来自 MediaWiki 1.48.0-wmf.8 英文环境，用于比较开闭标签所在行、内部段落和单元格缩进。原始记录没有注明页名、引擎与皮肤。`Demo` 仅用于本地回放。无法复现该环境时保留原样本。

按常规组清单的 `general` 和 `extensions` 配置站点及扩展。扩展版本为 `null` 表示站点未报告版本号。设置 `$wgParserEnableLegacyHeadingDOM = false` 以启用现代标题结构，然后按实际端口执行以下命令。

```sh
pnpm oracle:mediawiki http://localhost:8081/w/api.php
```

[录制脚本](./record.mjs)只更新常规组。[校验逻辑](./recording.ts)核对 `siteinfo`、页名和正文结构，拒绝旧式标题、站点模板依赖和真实文件。整组请求通过校验且没有 API 警告后才写入文件。

逐项审阅差异，删除输入或取消额外检查时同步移除对应文件。Parsoid、实际模板或已上传文件需要独立的录制组和可追溯的环境与资源版本。核对[正文目录位置](../../../.agents/docs/mediawiki-skins.md#目录出现的条件与位置)时另行实测，避免将其他皮肤的输出写入常规基线。

## 判断差异

在常规组的 `checks` 中按用例指定要核对的数据，先检查展开文本与语义树，再比较正文。仅添加能从本地输入确定的检查项。

| 检查项 | 站点证据 | 离线比较 |
| --- | --- | --- |
| `expanded` | 同一页名和源码的 `action=expandtemplates` 输出 | 编译状态完整，展开文本逐字一致 |
| `links` | 正文内链的目标页名 | 语义链接的页面部分，忽略顺序和重复，不含片段 |
| `images` | 文件名及 `imageinfo` 缺失状态 | 文件名集合。缺失文件另查说明页跳转、占位和外围结构 |
| `categories` | 分类名与排序键 | 显式分类声明及分类底栏。站点 `text` 不含底栏，正文单独比较 |

[对照测试](../../oracle/mediawiki.test.tsx)直接挂载 React 视图，合并相邻文本节点，比较标签层级、兼容类名、文本和引用导航。段落与 `h2` 另查行内内容间的空格，`pre` 逐字符比较 `textContent`。名称以 `heading` 开头的用例还比较主锚点和备用锚点。

Vector 2022 用 `meta[property="mw:PageProp/toc"]` 标明目录位置。有章节时，检查视图中唯一的目录及其链接，解码一次片段后须依次指向与站点一致的标题锚点。随后用同一标记替换视图副本中的目录，比较正文位置。没有章节时，视图应无目录，移除站点标记后仍须保留两侧的段落边界。

[结构比较](../../helpers/mediawikiDom.ts)会折叠空白，忽略 `wikitext-` 前缀类名和 `new`。服务端渲染后的预格式化空白、链接地址、实例前缀与属性需要在[渲染测试](../../render/)中单独验证。保留有意差异的依据见[MediaWiki 兼容范围](../../../.agents/docs/roadmap.md#mediawiki-兼容范围)。
