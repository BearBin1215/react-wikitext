const { existsSync, readFileSync } = require("node:fs");
const { dirname } = require("node:path");

const dist = dirname(require.resolve("react-wikitext"));

/** 按来源判断分块职责，纯转导出入口可能没有 source map。 */
function entrySources(files = Object.keys(require.cache)) {
  return files.flatMap((file) => {
    if (dirname(file) !== dist || !existsSync(file + ".map")) return [];
    return JSON.parse(readFileSync(file + ".map", "utf8")).sources;
  });
}

exports.entrySources = entrySources;
exports.includesReact = function includesReact() {
  return Object.keys(require.cache).some((file) =>
    /[/\\]node_modules[/\\]react(?:-dom)?[/\\]/u.test(file),
  );
};

exports.includesParser = function includesParser(files) {
  return entrySources(files).some((source) =>
    /(?:^|\/)src\/parser\/(?:scanner\/|default\.ts$)/u.test(source),
  );
};
