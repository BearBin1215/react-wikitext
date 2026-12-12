# MediaWiki 渲染对照

`cases.json` 记录站点版本、语言和 wikitext 输入，`expected/` 保存对应的 MediaWiki `action=parse` HTML。测试直接挂载 React 视图，比较标签层级、兼容类名、文本和引用导航，并检查段落和标题里行内元素之间的空格。运行 `pnpm test tests/oracle` 即可离线验证。

录制用 MediaWiki 1.43.11、中文（`zh`）、脚本路径 `/w` 的空站点。配置 `$wgParserEnableLegacyHeadingDOM = false`，请求使用 `vector-2022` 皮肤，以录制现代标题 DOM。更新样本后运行以下命令，并审阅 HTML 差异；录制器会拒绝旧标题结构。

```sh
pnpm oracle:mediawiki http://localhost:8080/w/api.php
```

增补用例时优先选择有明确 MediaWiki 行为、且曾出现分歧的输入。移除用例时一并删除对应的 HTML。标题用例同时比较主锚点与备用锚点。已知差异见[路线图](../../../.agents/docs/roadmap.md)，其他属性、链接地址、实例前缀和预格式化空白由 `tests/render/` 单独检查。引用错误及其诊断由 `tests/render/references.test.tsx` 检查；错误文案可通过 `labels` 定制，不与站点系统消息逐字比较。
