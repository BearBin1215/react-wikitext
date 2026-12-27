import { writeFileSync } from "node:fs";
import { prepareWikitext, serializeWikitextRenderSnapshot } from "react-wikitext/hast";
import { parseWikitext } from "react-wikitext/parse";
import { EXTRA_CONTENT } from "../pages/source.mjs";

const document = parseWikitext("== Head ==\n[[A|label]]" + EXTRA_CONTENT);
const prepared = prepareWikitext(document, {
  resolveLink: () => ({ href: "/wiki/A" }),
});
const snapshot = serializeWikitextRenderSnapshot(prepared);
writeFileSync(new URL("./snapshot.json", import.meta.url), JSON.stringify(snapshot));
console.log("view-only snapshot generated.");
