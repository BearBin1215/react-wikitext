import { fileURLToPath } from "node:url";
import { ConsumerPagesPlugin } from "../webpack/pages.mjs";

export default {
  mode: "production",
  performance: false,
  devtool: false,
  target: "web",
  context: fileURLToPath(new URL(".", import.meta.url)),
  entry: { index: "./main.js" },
  resolve: {
    tsconfig: false,
  },
  output: {
    path: fileURLToPath(new URL("./dist-webpack", import.meta.url)),
    filename: "bundle.js",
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
