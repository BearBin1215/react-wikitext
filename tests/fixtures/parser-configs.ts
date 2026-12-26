import type { ParserConfig } from "react-wikitext/configs";

/** 测试和验收台共用的站点示例。按整张词表替换，使空词表也能关闭相应语法。 */
export const CONFIG_PRESETS: Record<"minimum" | "zhwiki", Partial<ParserConfig>> = {
  minimum: {
    ext: [],
    namespaces: { 0: "", 6: "File", 10: "Template", 14: "Category", 828: "Module" },
    nsid: { "": 0, file: 6, template: 10, category: 14, module: 828 },
    img: {},
    functionHook: [],
    variable: [],
    parserFunction: [{}, {}, [], []],
    doubleUnderscore: [[], [], {}, {}],
    redirection: ["#redirect"],
    variants: [],
  },
  zhwiki: {
    redirection: ["#redirect", "#重定向", "#重新導向"],
    variants: ["zh", "zh-hans", "zh-hant", "zh-cn", "zh-tw", "zh-hk", "zh-sg", "zh-my", "zh-mo"],
  },
};
