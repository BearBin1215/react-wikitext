import { createTemplateTableProvider, createWikitextCompiler } from "react-wikitext/expand";
import { createWikiparser } from "react-wikitext/parse";
import { attachWikitextWorker } from "react-wikitext/worker";

const table = createTemplateTableProvider({
  key: "consumer:worker",
  revision: "v1",
  templates: {
    "Template:Hello": "{{Greeter|Hello}} {{{name|world}}}!",
    "Template:Greeter": "{{{1}}}",
  },
});

// 收到首个编译的取消信号后才返回模板，确保其他预览仍在等待同一批次。
let confirmCancellation;
const cancelled = new Promise((resolve) => {
  confirmCancellation = resolve;
});
const batches = new Set();
const compiler = createWikitextCompiler({
  parser: createWikiparser(),
  provider: {
    key: table.key,
    open(context) {
      if (context.key === "cancelled") {
        context.signal.addEventListener("abort", confirmCancellation, { once: true });
      }
      const snapshot = table.open(context);
      return {
        ...snapshot,
        async getMany(titles, requests) {
          const batch = titles.join("|");
          if (batches.has(batch)) throw new Error(`Duplicate template batch: ${batch}`);
          batches.add(batch);
          await cancelled;
          requests[0].signal.throwIfAborted();
          return snapshot.getMany(titles, requests);
        },
      };
    },
  },
});
attachWikitextWorker(self, { compiler });
