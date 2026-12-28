---
name: react-wikitext-parity
description: 对照 MediaWiki 与 react-wikitext 的正文渲染，复现差异、判断是否应当对齐，或验证兼容性修复。
---

# MediaWiki 渲染对照

已有样本的离线验证和基线更新见[录制说明](../../../tests/fixtures/mediawiki/README.md)。判断差异是否需要修正时，核对[MediaWiki 兼容范围](../../docs/mediawiki-differences.md#mediawiki-兼容范围)。

## 实测环境

优先复用用户提供的 `api.php` 地址。本地使用 Docker 时，用 `docker ps -a` 查看已有容器及运行状态，按实际端口映射和脚本路径（如 `/w/api.php` 或 `/api.php`）确定地址。Docker 服务或容器未启动时，先处理启动问题，避免重复部署。

确需实测但本地尚无部署时，按[复现条件](../../docs/mediawiki-differences.md#复现条件)说明所需版本、语言和相关扩展，请用户准备站点并提供地址，或征得授权后自行在本地部署临时站点。已有相应授权时直接按授权范围处理。

## 临时对照

从仓库根目录向脚本传入 JSON 字符串数组，替换示例地址。核对[正文目录位置](../../docs/mediawiki-skins.md#目录出现的条件与位置)时，在地址后追加 `vector`。

```powershell
'["a\n\nb","a\n<references/>\n\nb"]' | node .agents/skills/react-wikitext-parity/scripts/compare.mjs http://localhost:8081/w/api.php
```

脚本不改写基线。`generator` 和 `lang` 标明站点版本和语言。`sameStructure` 比较[归一化后的结构](../../../tests/helpers/mediawikiDom.ts)，`samePreText` 逐字符比较 `pre` 文本。两项都只检查解析后的静态 HTML。涉及节点复用或导航时，按[渲染与快照回归](../../docs/verification.md#渲染与快照回归)验证。
