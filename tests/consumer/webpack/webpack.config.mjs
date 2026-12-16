import { fileURLToPath } from "node:url";
import { writeWebpackPages } from "../browser/pages.mjs";

const dist = fileURLToPath(new URL("./dist", import.meta.url));

class ConsumerPagesPlugin {
  apply(compiler) {
    compiler.hooks.afterEmit.tap("ConsumerPagesPlugin", () => {
      writeWebpackPages(dist);
    });
  }
}

export default {
  mode: "production",
  devtool: false,
  target: "web",
  context: fileURLToPath(new URL(".", import.meta.url)),
  entry: {
    index: "./root.js",
    components: "./components.js",
    layers: "./layers.js",
    parse: "./parse.js",
    "worker-page": "./worker-page.js",
  },
  resolve: {
    // 忽略仓库的源码别名，验证发布包的 exports。
    tsconfig: false,
  },
  output: {
    path: dist,
    filename: "[name].js",
    chunkFilename: "[name].js",
    clean: true,
  },
  experiments: {
    css: true,
  },
  optimization: {
    minimize: true,
  },
  plugins: [new ConsumerPagesPlugin()],
  stats: "errors-warnings",
};
