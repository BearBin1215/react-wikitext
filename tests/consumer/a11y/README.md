# 屏幕阅读器人工抽查

仓库自动化检查覆盖 axe、键盘操作、目录控件状态、脚注跳转和动态错误区域。它不会实际播放或聆听屏幕阅读器语音，所以这些结果不能代替本页的人工抽查。

## 启动验收页

此页面必须加载构建后的 npm 包；请使用下面列出的生产预览命令。

在仓库根目录运行以下命令：

    pnpm build
    pnpm test:a11y:build
    pnpm exec vite preview --config tests/consumer/a11y/vite.config.mjs --host 127.0.0.1 --port 4173 --strictPort

保持预览命令运行，然后打开 http://127.0.0.1:4173/。自动化浏览器检查可在另一个终端运行 pnpm test:a11y；它会自行构建并启动测试宿主。

## 操作步骤

Windows 自带 Narrator 可从开始菜单搜索并启动。也可按 Windows 徽标键、Ctrl、Enter 开启或关闭；该快捷键需在 Narrator 设置中启用。详见 [Microsoft Narrator 指南](https://support.microsoft.com/en-us/accessibility/windows/narrator/chapter-1-introducing-narrator)。启动辅助技术后刷新验收页。

1. 用 Tab 移动到目录开关。此页使用英文默认文案：默认主题初始应读到 “Toggle table of contents hide”和未选中；按空格后目录收起，应改读 “show”和已选中。Minerva 的初始状态相反，按空格后列表展开。记录屏幕阅读器怎样表达这些状态。
2. 移动到目录链接并按 Enter。确认目标标题可见，继续阅读时能定位到正确章节。
3. 移动到正文中的脚注链接并打开脚注，再用脚注回链返回正文。正文显示方括号编号，例如 [1]，英文可访问名称为 “Reference [1]”；单条回链名称以 “↑” 开头，重复回链显示 1.0、1.1。确认播报和语音控制是否能区分跳转方向及同名链接。
4. 移动到“Trigger render error”按钮并按 Enter。确认新增的错误提示会被朗读，并能读到源码内容。

## 记录结果

记录所用浏览器及版本、屏幕阅读器及版本，以及每步的预期和实际朗读。若名称、状态、跳转位置或错误播报不符合预期，保留具体步骤和听到的文字，便于形成回归用例。

浏览器自动化通过只证明 DOM、键盘和浏览器可访问性接口满足断言；未完成真实朗读时，应将屏幕阅读器人工抽查保留为待验收项。
