import { writeFileSync } from "node:fs";
import { prepareWikitext, serializeWikitextRenderSnapshot } from "react-wikitext/hast";
import { parseWikitext } from "react-wikitext/parse";
import { OPTIONAL_HTML_SOURCE } from "../optional-html.mjs";
import { TABLE_CAPTIONS_SOURCE } from "../table-captions.mjs";
import { REFERENCE_SPACING_SOURCE } from "../reference-spacing.mjs";

const document = parseWikitext(
  "== Head ==\n[[A|label]]" +
    OPTIONAL_HTML_SOURCE +
    TABLE_CAPTIONS_SOURCE +
    REFERENCE_SPACING_SOURCE,
);
const prepared = prepareWikitext(document, {
  resolveLink: () => ({ href: "/wiki/A" }),
});
const snapshot = serializeWikitextRenderSnapshot(prepared);
writeFileSync(new URL("./snapshot.json", import.meta.url), JSON.stringify(snapshot));
console.log("view-only snapshot generated.");
