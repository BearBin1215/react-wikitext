/** 调用、重定向和扩展正文不继承外层目录。链接目标的开关由链接本身读取。 */
const boundaries = new Set([
  "template",
  "magic-word",
  "arg",
  "redirect",
  "ext",
  "link-target",
  "ext-link-url",
]);

export function inheritsToc(type: string): boolean {
  return !boundaries.has(type);
}
