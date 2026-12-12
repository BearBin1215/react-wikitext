import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Wikitext } from "react-wikitext";

const source = `<p class="host-copy">Host paragraph</p>

{| class="wikitable"
|-
! Heading
|-
| Cell
|}

{{Box|name=value}}

<syntaxhighlight lang="text">first line
second line</syntaxhighlight>

[[File:Missing.png|thumb|Caption]]

<gallery>
Missing.png|Gallery caption
</gallery>`;

export function mountStylesFixture(className = "wikitext-ui") {
  const root = document.getElementById("root");
  if (!root) throw new Error("missing root");
  createRoot(root).render(createElement(Wikitext, { source, className }));
}
