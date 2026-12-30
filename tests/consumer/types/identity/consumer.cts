// 与 consumer.mts 保持一致，分别经过 import 和 require 声明入口。
import type { WikitextNodeMap } from "react-wikitext/ast";
import { prepareWikitext } from "react-wikitext/hast";
import { createWikiparser, parseWikitext } from "react-wikitext/parse";
import { findNodeAtOffset, flattenNodes, isNodeType } from "react-wikitext/query";
import { createWikitextProcessor } from "react-wikitext/unified";
import type { WikitextViewProps } from "react-wikitext/view";

const callout: WikitextNodeMap["identityCallout"] = {
  type: "identityCallout",
  id: "callout",
  identityLabel: "shared",
};
void callout;

const document = parseWikitext("text");
for (const node of document.ast.children) {
  if (node.type === "identityCallout") {
    const label: "shared" = node.identityLabel;
    void label;
  }
}
for (const node of flattenNodes(document.ast)) {
  if (isNodeType(node, "identityCallout")) {
    const label: "shared" = node.identityLabel;
    void label;
  }
}
const selected = findNodeAtOffset(document, 0);
if (selected?.type === "identityCallout") {
  const label: "shared" = selected.identityLabel;
  void label;
}

const snapshot = prepareWikitext(document, {
  handlers: {
    identityCallout: (node) => {
      const label: "shared" = node.identityLabel;
      void label;
      return undefined;
    },
  },
});
const rootLabel: "shared" | undefined = snapshot.hast.data?.identityLabel;
void rootLabel;

const props: WikitextViewProps = {
  snapshot,
  components: {
    p: ({ node, semantic, snapshot: current }) => {
      const elementLabel: "shared" | undefined = node?.data?.identityLabel;
      const currentLabel: "shared" | undefined = current.hast.data?.identityLabel;
      if (semantic?.type === "identityCallout") {
        const label: "shared" = semantic.identityLabel;
        void label;
      }
      void elementLabel;
      void currentLabel;
      return null;
    },
  },
  onRenderError: (_error, { node }) => {
    if (node.type === "identityCallout") {
      const label: "shared" = node.identityLabel;
      void label;
    }
  },
};
void props;

const processor = createWikitextProcessor({ parser: createWikiparser() });
processor.useHast(() => (tree) => {
  const label: "shared" | undefined = tree.data?.identityLabel;
  void label;
});
