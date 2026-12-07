import { existsSync, readFileSync } from "node:fs";
import type { Config } from "release-it";

export default {
  git: {
    commitMessage: "chore: release v${version}",
    tagName: "v${version}",
    tagAnnotation: "chore: release v${version}",
  },
  github: {
    release: true,
    releaseName: "v${version}",
    tokenRef: "GH_TOKEN",
    // release-it 会传入上下文，但公开类型把回调声明成无参数函数。
    releaseNotes: (context?: { version: string; changelog: string }) => {
      if (!context) {
        throw new Error("release-it did not provide its release context.");
      }
      const { version, changelog } = context;
      const notes = new URL(`./.github/releases/v${version}.md`, import.meta.url);
      return existsSync(notes)
        ? `${readFileSync(notes, "utf8").trim()}\n\n${changelog}`
        : changelog;
    },
  },
  npm: {
    // 只跳过 npm publish；npm 插件同时负责写入 package.json 版本号，整体禁用会丢失 bump
    publish: false,
  },
  plugins: {
    "@release-it/conventional-changelog": {
      preset: {
        name: "conventionalcommits",
        types: [
          { type: "feat", section: "🚀 新特性" },
          { type: "fix", section: "🐛 问题修复" },
          { type: "perf", section: "⚡ 性能优化" },
          { type: "refactor", section: "♻️ 重构", effect: "changelog" },
          { type: "docs", section: "📚 文档", effect: "changelog" },
          { type: "build", section: "🛠️ 构建", effect: "changelog" },
          { type: "ci", section: "🤖 CI", effect: "changelog" },
          { type: "test", section: "🧪 测试", effect: "changelog" },
          { type: "chore", section: "🧹 杂项", effect: "changelog" },
          { type: "revert", section: "↩️ 回滚", effect: "changelog" },
          { type: "style", effect: "hidden" },
        ],
      },
    },
  },
} satisfies Config;
