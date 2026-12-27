import assert from "node:assert/strict";
import { checkBuild } from "../check-build.mjs";

const build = checkBuild(new URL("./dist-webpack/", import.meta.url), "webpack", ["index.html"]);
assert(build.jsAssets.includes("bundle.js"));
assert(build.cssAssets.includes("bundle.css"));
