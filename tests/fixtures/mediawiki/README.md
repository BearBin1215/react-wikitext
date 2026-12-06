# MediaWiki 渲染对照

`cases.json` 记录站点版本、语言和 wikitext 输入，`expected/` 保存对应的 MediaWiki `action=parse` HTML。测试直接挂载 React 视图，比较标签层级、兼容类名和文本，并检查段落和标题里行内元素之间的空格。运行 `pnpm test tests/oracle` 即可离线验证。

录制用 MediaWiki 1.43.11、中文（`zh`）、脚本路径 `/w` 的空站点。更新样本后运行以下命令，并审阅 HTML 差异。

```sh
pnpm oracle:mediawiki http://localhost:8080/w/api.php
```

增补用例时优先选择有明确 MediaWiki 行为、且曾出现分歧的输入。移除用例时一并删除对应的 HTML。已知差异见[路线图](../../../.agents/docs/roadmap.md)，属性、链接地址、标题锚点和预格式化空白由 `tests/render/` 单独检查。
