import { checkBuild } from "../check-build.mjs";

checkBuild(new URL("./dist/", import.meta.url), "webpack");
