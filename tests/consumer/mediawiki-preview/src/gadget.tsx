import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Wikitext } from "react-wikitext";
// oxlint-disable-next-line import/no-unassigned-import -- load the package stylesheet
import "react-wikitext/components.css";
// oxlint-disable-next-line import/no-unassigned-import -- load the gadget stylesheet
import "./gadget.css";

type MediaWikiRuntime = {
  config: { get: (key: string) => unknown };
  hook: (name: string) => { add: (callback: () => void) => void };
};

declare global {
  interface Window {
    mw?: MediaWikiRuntime;
  }
}

const PAGE_NAME = "WikitextPreviewTest";
const INITIAL_SOURCE = [
  "== 正文沿用站点样式 ==",
  "这是一个段落，包含[[首页|内部链接]]和[https://www.mediawiki.org 外部链接]。",
  "",
  "=== 列表与表格 ===",
  "* 第一项",
  "* 第二项",
  "",
  '{| class="wikitable"',
  "|+ 即时预览示例",
  "! 名称 !! 值",
  "|-",
  "| 样式入口 || components.css",
  "|}",
  "",
  "== 库专有界面 ==",
  "{{未展开模板|参数=示例}}",
  "[[File:PreviewMissingImage.png|thumb|240px|本地图片占位]]",
].join("\n");

function PreviewWidget() {
  const [source, setSource] = useState(INITIAL_SOURCE);
  const [previewSource, setPreviewSource] = useState(INITIAL_SOURCE);
  const pending = source !== previewSource;

  useEffect(() => {
    if (source === previewSource) {
      return;
    }

    const timer = window.setTimeout(() => {
      setPreviewSource(source);
    }, 180);

    return () => window.clearTimeout(timer);
  }, [previewSource, source]);

  return (
    <section className="rw-live-preview" aria-label="Wikitext 即时预览">
      <div className="rw-live-preview__editor">
        <label htmlFor="rw-live-preview-source">编辑 wikitext</label>
        <textarea
          id="rw-live-preview-source"
          value={source}
          onChange={(event) => setSource(event.currentTarget.value)}
          spellCheck={false}
        />
        <output aria-live="polite">{pending ? "正在更新预览…" : "预览已同步"}</output>
      </div>
      <div className="rw-live-preview__output">
        <Wikitext className="wikitext-ui" source={previewSource} lang="zh-CN" />
      </div>
    </section>
  );
}

function mountPreview() {
  const mw = window.mw;
  if (mw?.config.get("wgPageName") !== PAGE_NAME) {
    return;
  }

  const article = document.querySelector<HTMLElement>(".mw-parser-output");
  if (!article || document.getElementById("rw-live-preview-mount")) {
    return;
  }

  const mount = document.createElement("div");
  mount.id = "rw-live-preview-mount";
  article.prepend(mount);
  createRoot(mount).render(<PreviewWidget />);
}

const mw = window.mw;
if (mw) {
  mw.hook("wikipage.content").add(mountPreview);
  if (document.readyState !== "loading") {
    mountPreview();
  }
}
