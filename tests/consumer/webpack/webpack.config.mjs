import { fileURLToPath } from "node:url";
import { ConsumerPagesPlugin } from "./pages.mjs";

export default {
  mode: "production",
  performance: false,
  devtool: false,
  target: "web",
  context: fileURLToPath(new URL(".", import.meta.url)),
  entry: {
    index: "../pages/index.mjs",
    components: "../pages/components.mjs",
    layers: "../pages/layers.mjs",
    parse: "../pages/parse.mjs",
    worker: "./worker-page.js",
  },
  resolve: {
    // 忽略仓库的源码别名，验证发布包的 exports。
    tsconfig: false,
  },
  output: {
    path: fileURLToPath(new URL("./dist", import.meta.url)),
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
