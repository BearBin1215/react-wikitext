import type { WikitextNodeBase } from "react-wikitext/ast";

declare module "react-wikitext/ast-types" {
  interface WikitextNodeMap {
    identityCallout: WikitextNodeBase<"identityCallout"> & {
      readonly identityLabel: "shared";
    };
  }
}

declare module "hast" {
  interface RootData {
    identityLabel?: "shared";
  }
  interface ElementData {
    identityLabel?: "shared";
  }
}
