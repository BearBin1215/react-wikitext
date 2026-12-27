import * as path from "node:path";
import { defineConfig } from "@rspress/core";
import { pluginPreview } from "@rspress/plugin-preview";
import { entries } from "../build/entries.ts";

const repository = "https://github.com/BearBin1215/react-wikitext";

export default defineConfig({
  root: path.join(__dirname, "docs"),
  outDir: path.join(__dirname, "doc_build"),
  themeDir: path.join(__dirname, "theme"),
  lang: "en",
  title: "react-wikitext",
  description: "React components for rendering wikitext.",
  llms: true,
  locales: [
    {
      lang: "en",
      label: "English",
      title: "react-wikitext",
      description: "React components for rendering wikitext.",
    },
    {
      lang: "zh",
      label: "中文",
      title: "react-wikitext",
      description: "用于渲染 wikitext 的 React 组件。",
    },
  ],
  globalStyles: path.join(__dirname, "styles/global.css"),
  markdown: {
    defaultWrapCode: true,
    link: {
      checkDeadLinks: {
        excludes: ["/llms.txt", "/llms-full.txt", "/zh/llms.txt", "/zh/llms-full.txt"],
      },
      checkAnchors: true,
      autoPrefix: true,
    },
  },
  themeConfig: {
    socialLinks: [
      { icon: "github", mode: "link", content: repository },
      { icon: "npm", mode: "link", content: "https://www.npmjs.com/package/react-wikitext" },
    ],
    editLink: { docRepoBaseUrl: `${repository}/blob/main/website/docs` },
    footer: { message: "GPL-3.0-or-later · react-wikitext" },
  },
  plugins: [pluginPreview()],
  builderConfig: {
    resolve: {
      alias: Object.fromEntries(
        entries.map(({ id, source }) => [`${id}$`, path.resolve(__dirname, "..", source)]),
      ),
    },
  },
});
