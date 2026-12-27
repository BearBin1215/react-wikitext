# react-wikitext

English | [简体中文](https://github.com/BearBin1215/react-wikitext/blob/main/README.zh.md) | [Documentation](https://react-wikitext.pages.dev/)

Render MediaWiki-style wikitext in React. Display source directly, parse and query a semantic tree, or prepare a render snapshot on the server. The built-in TypeScript parser accepts site-specific configuration and runs without Wikimedia or any other external service.

## Installation

```bash
pnpm add react-wikitext
```

React `>=18.2 <20` is a required peer dependency. Installation and server use require Node `^22.13 || >=24.11`.

## Quick start

```tsx
import { Wikitext } from "react-wikitext";
import "react-wikitext/styles.css";

const source = "== Example ==\nSee [[Help|the guide]].";

export function Article() {
  return <Wikitext className="wikitext-theme" source={source} lang="en" />;
}
```

Import `styles.css` once and use `wikitext-theme` for the full theme. To keep your existing article styles, use `components.css` with `wikitext-ui`. See [Styling and components](https://react-wikitext.pages.dev/guide/customization).

Local fragments work by default. Supply URLs through `prepareOptions.resolveLink` for links to other pages and `prepareOptions.resolveImage` for images. See [Syntax support](https://react-wikitext.pages.dev/guide/syntax-support) for default output.

## Explicit pipeline

For server-side preparation, worker parsing, caching, or custom plugins, use the explicit parse → prepare → view pipeline:

```tsx
import { createWikiparser } from "react-wikitext/parse";
import { prepareWikitext } from "react-wikitext/hast";
import { WikitextView } from "react-wikitext/view";
import "react-wikitext/styles.css";

const source = "== Example ==\nSee [[Help|the guide]].";
const parser = createWikiparser();
const parsed = parser.parse(source, { pageName: "Example" });
const prepared = prepareWikitext(parsed);

export function Article() {
  return <WikitextView className="wikitext-theme" snapshot={prepared} lang="en" />;
}
```

Clients displaying prepared snapshots can import `WikitextView` from `react-wikitext/view` to avoid loading the parser. Snapshots contain page and template source. Check the reader’s access before sending them. See [Server rendering](https://react-wikitext.pages.dev/guide/server-rendering).

## Template expansion

Templates and parser functions render as placeholders by default. To expand them, use `createWikitextCompiler` from `react-wikitext/expand` with a template table or a callback that supplies template source. The compiler supports a subset of pure wikitext functions and does not run Lua. Pass the resulting `snapshot` directly to `prepareWikitext`. See [Template expansion](https://react-wikitext.pages.dev/guide/templates).

## Entry points

One npm package includes ESM, CJS, and type declarations. Combine `/parse` with `/query` for standalone parsing and queries, or import `createWikitextParser` from `/ast` for a custom parser. See [Entry points](https://react-wikitext.pages.dev/api/) for all subpaths and their dependencies.

## Security

- HTML and scripts inside wikitext are never executed; external content is treated as untrusted source.
- Semantic and HAST plugins, handlers, and resolver output pass through the library's final validation and sanitization stages. Custom React components are host code and must be reviewed as trusted code.
- Images are disabled by default. Source HTML images and plugin images require separate authorization.

See the [security model](https://react-wikitext.pages.dev/guide/security) for the full rules.

## Documentation

- The site tracks the main branch and may include unreleased changes. Check your installed package's metadata and the [compatibility and upgrade notes](https://react-wikitext.pages.dev/project/status) before upgrading.
- See the [contributing guide](https://github.com/BearBin1215/react-wikitext/blob/main/CONTRIBUTING.md) for local development.
- [llms.txt](https://react-wikitext.pages.dev/llms.txt) indexes the English pages. [llms-full.txt](https://react-wikitext.pages.dev/llms-full.txt) contains their full text. Append `.md` to a page URL for its Markdown source.

## License

Distributed under GPL-3.0-or-later. Third-party attributions and license texts are in `NOTICE` and `THIRD_PARTY_LICENSES` at the repository root.
