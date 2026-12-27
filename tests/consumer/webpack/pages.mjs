import { writeFileSync } from "node:fs";
import { join } from "node:path";

export class ConsumerPagesPlugin {
  apply(compiler) {
    compiler.hooks.afterEmit.tap("ConsumerPagesPlugin", ({ entrypoints, outputOptions }) => {
      for (const [name, entry] of entrypoints) {
        const files = entry.getFiles();
        const css = files.filter((file) => file.endsWith(".css"));
        const js = files.filter((file) => file.endsWith(".js"));
        writeFileSync(
          join(outputOptions.path, `${name}.html`),
          `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>react-wikitext ${name} consumer</title>
    ${css.map((file) => `<link rel="stylesheet" href="./${file}" />`).join("\n")}
  </head>
  <body>
    ${name === "parse" || name === "worker" ? "" : '<div id="root"></div>'}
    ${js.map((file) => `<script src="./${file}"></script>`).join("\n")}
  </body>
</html>
`,
        );
      }
    });
  }
}
