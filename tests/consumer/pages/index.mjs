import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Wikitext } from "react-wikitext";
// oxlint-disable-next-line import/no-unassigned-import -- full theme entry
import "react-wikitext/styles.css";
import { SOURCE, EXTRA_CONTENT } from "./source.mjs";

const root = globalThis.document.getElementById("root");
if (!root) {
  throw new Error("missing root");
}
createRoot(root).render(
  createElement(Wikitext, {
    className: "wikitext-theme",
    source: SOURCE + EXTRA_CONTENT,
  }),
);
