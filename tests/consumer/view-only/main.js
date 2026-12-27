import { createElement, useEffect } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { WikitextView } from "react-wikitext/view";
// oxlint-disable-next-line import/no-unassigned-import -- CSS entry
import "react-wikitext/styles.css";
import snapshot from "./snapshot.json";

const root = globalThis.document.getElementById("root");
if (!root) {
  throw new Error("missing root");
}
if (globalThis.hydrationSnapshot) {
  const serverNodes = root.querySelectorAll("*");
  function HydratedView() {
    useEffect(() => {
      const nodes = root.querySelectorAll("*");
      globalThis.reusedServerNodes =
        nodes.length === serverNodes.length &&
        Array.from(nodes).every((node, index) => node === serverNodes[index]);
    }, []);
    return createElement(WikitextView, { snapshot: globalThis.hydrationSnapshot });
  }
  hydrateRoot(root, createElement(HydratedView));
} else {
  createRoot(root).render(
    createElement(WikitextView, { className: "wikitext-theme", snapshot, idPrefix: "" }),
  );
}
