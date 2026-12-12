import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Wikitext } from "react-wikitext";
// oxlint-disable-next-line import/no-unassigned-import -- webpack CSS entry
import "react-wikitext/styles.css";
import { SOURCE } from "./fixture.js";
import { OPTIONAL_HTML_SOURCE } from "../optional-html.mjs";
import { TABLE_CAPTIONS_SOURCE } from "../table-captions.mjs";
import { REFERENCE_SPACING_SOURCE } from "../reference-spacing.mjs";

const root = globalThis.document.getElementById("root");
if (!root) {
  throw new Error("missing root");
}
createRoot(root).render(
  createElement(Wikitext, {
    className: "wikitext-theme",
    source: SOURCE + OPTIONAL_HTML_SOURCE + TABLE_CAPTIONS_SOURCE + REFERENCE_SPACING_SOURCE,
  }),
);
