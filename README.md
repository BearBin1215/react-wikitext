# react-wikitext

English | [简体中文](https://github.com/BearBin1215/react-wikitext/blob/main/README.zh.md) | [Document](https://react-wikitext.pages.dev/)

React components for rendering wikitext.

```text
parser → source syntax tree → typed wiki AST → HAST → React
```

Set `retainSyntax: true` to keep the source syntax tree in the parse snapshot for debugging.

## Features

- **Typed core data**: parse snapshots, semantic ASTs, HAST, and render snapshots have explicit types and separate entry points. They can be inspected, serialized, and composed independently.
- **Safe by default**: source-derived output uses React elements, never `dangerouslySetInnerHTML`; final sanitization runs after all plugins.
- **No external services**: no dependency on Wikimedia, font CDNs, or any external API at runtime.
- **Pluggable parser**: use the built-in TypeScript parser or supply your own with `createWikitextParser` from `react-wikitext/ast`.
- **Optional template expansion**: expand supported templates and pure wikitext functions with `createWikitextCompiler` and a host-provided template provider before parsing.
- **Debug panels**: inspect parse or render snapshots with `AstTree` and `NodeInspector` from the optional `/devtools` entry.
- **Load only what you need**: ESM and CJS builds, type declarations, and subpath entry points.

## Installation

```bash
pnpm add react-wikitext
```

React is a peer dependency, `>=18.2 <20`. Import the stylesheet once:

```ts
import "react-wikitext/styles.css";
```

Add `className="wikitext-theme"` to containers that need the library theme. When using a MediaWiki site's styles, you can omit both the theme class and stylesheet import.

To preserve host body styles while styling library interfaces such as template placeholders, galleries, and errors, use `react-wikitext/components.css` with `className="wikitext-ui"`. The full theme includes these rules, so import only one. Both entries provide low-specificity defaults and support CSS `@import … layer(...)` for host cascade ordering; see [Styling and components](./website/docs/en/guide/customization.mdx).

## Quick start

The `Wikitext` component from the root entry handles parsing, preparation, and rendering with the default parser and configuration:

```tsx
import { Wikitext } from "react-wikitext";
import "react-wikitext/styles.css";

const source = "== Example ==\nSee [[Help|the guide]].";

export function Article() {
  return <Wikitext className="wikitext-theme" source={source} lang="en" />;
}
```

Internal links are plain text by default. Use `prepareOptions.resolveLink` for navigation and `prepareOptions.resolveImage` for file URLs. To expand templates, use the optional [template compiler](#template-expansion). See [Quick Start](https://react-wikitext.pages.dev/guide/quick-start) and [Syntax support](https://react-wikitext.pages.dev/guide/syntax-support) for the default output of each construct.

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

The render snapshot is serializable, so preparation can run on the server or in a worker. See [How it works](https://react-wikitext.pages.dev/guide/concepts) and [Server rendering](https://react-wikitext.pages.dev/guide/server-rendering).

## Template expansion

`createWikitextCompiler` (`react-wikitext/expand`) is an optional compilation stage before parsing. It expands a supported subset of templates and pure wikitext functions using source supplied by a host provider. It does not execute Lua, read site state, or make network requests itself. Without it, templates and parser functions render as placeholders. See [Template expansion](https://react-wikitext.pages.dev/guide/templates).

The root `Wikitext` entry handles the default render path. `/expand` adds optional content compilation; `/worker`, `/preview`, and `/devtools` provide optional execution, scheduling, and inspection tools. Load these subpaths only when your application needs them.

## Entry points

| Entry point           | Purpose                                                                 |
| --------------------- | ------------------------------------------------------------------------ |
| `react-wikitext`      | Source component `Wikitext` and view component `WikitextView`             |
| `react-wikitext/view` | Render a prepared snapshot without loading a parser                     |
| Other subpaths        | `/parse`, `/ast`, `/query`, `/hast`, `/expand`, `/preview`, `/worker`, `/unified`, `/configs`, `/devtools`, and styles: see [Entry points](https://react-wikitext.pages.dev/api/) |

The root entry is the main entry. Hosts that prepare documents on the server, parse in a worker, or only render should use `react-wikitext/view`, which does not load the default parser. `/unified` provides a fixed-order plugin integration, not the full unified `Processor` lifecycle. See [Entry points](https://react-wikitext.pages.dev/api/) for the public types and exports of each subpath.

## Security

- HTML and scripts inside wikitext are never executed; external content is treated as untrusted source.
- Semantic and HAST plugins, handlers, and resolver output pass through the library's final validation and sanitization stages. Custom React components are host code and must be reviewed as trusted code.
- The library makes no network requests; images load only from addresses returned by a host resolver and validated by the library.

See the [security model](https://react-wikitext.pages.dev/guide/security) for the full rules.

## Documentation

- [Documentation site](https://react-wikitext.pages.dev/) covers the pipeline, supported syntax, server rendering, customization, and troubleshooting.
- [中文文档](https://react-wikitext.pages.dev/zh/)
- Documentation source lives in `website/`; preview locally with `pnpm docs:dev`.
- The site tracks the main branch and may include unreleased changes. Check your installed package's metadata and the [compatibility and upgrade notes](https://react-wikitext.pages.dev/project/status) before upgrading.
- Contributing: [CONTRIBUTING.md](./CONTRIBUTING.md).

## Working with AI

The docs site publishes plain-text files for LLMs on every build:

- [llms.txt](https://react-wikitext.pages.dev/llms.txt): an index file with descriptions and links for every page
- [llms-full.txt](https://react-wikitext.pages.dev/llms-full.txt): the whole site content merged into a single file

When citing a single page, appending `.md` to its URL gives the plain-Markdown version of that page. The Chinese site publishes the same files at `/zh/llms.txt` and `/zh/llms-full.txt`.

## License

Distributed under GPL-3.0-or-later. Third-party attributions and license texts are in `NOTICE` and `THIRD_PARTY_LICENSES` at the repository root.
