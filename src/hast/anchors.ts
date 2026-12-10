/** 片段敏感字符统一编码为 `.HH`，避免 `#`、`%`、`?`、`/` 破坏片段匹配。 */
function escapeIdCharacter(character: string): string {
  const code = character.codePointAt(0) ?? 0;
  if (code >= 0x80) {
    return character;
  }
  return `.${code.toString(16).toUpperCase()}`;
}

/**
 * 生成片段安全的标题锚点：空白折叠为 `_`，控制字符移除，
 * `#`、`%`、`?`、`/` 等片段敏感字符编码为 `.HH`。
 *
 * 标题锚点与页内片段链接共用同一份规则，保证文档内跳转能命中本库生成的锚点。
 */
export function slugify(text: string): string {
  return (
    text
      .trim()
      .replace(/\s+/gu, "_")
      // oxlint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F]/gu, "")
      .replace(/[^\p{L}\p{N}\p{M}_.:-]/gu, escapeIdCharacter)
  );
}
