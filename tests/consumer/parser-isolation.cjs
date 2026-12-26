const { existsSync, readFileSync } = require("node:fs");
const { dirname, resolve } = require("node:path");

const dist = resolve(__dirname, "../../dist");

/** 从打包分块的源码路径识别默认解析器，避免依赖分块名、外部包或全局变量。 */
exports.includesParser = function includesParser(files = Object.keys(require.cache)) {
  return files.some((file) => {
    if (dirname(file) !== dist || !existsSync(file + ".map")) return false;
    const { sources } = JSON.parse(readFileSync(file + ".map", "utf8"));
    return sources.some((source) => /(?:^|\/)src\/parse\/(?:native\/|default\.ts$)/u.test(source));
  });
};
