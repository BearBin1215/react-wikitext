import { createTemplateTableProvider, createWikitextCompiler } from "react-wikitext/expand";
import { createWikiparser } from "react-wikitext/parse";
import { attachWikitextWorker } from "react-wikitext/worker";

const compiler = createWikitextCompiler({
  parser: createWikiparser(),
  provider: createTemplateTableProvider({
    key: "consumer:vite-worker",
    revision: "v1",
    templates: { "Template:Hello": "Hello {{{name|world}}}!" },
  }),
});
attachWikitextWorker(self, { compiler });
