const depth = 12;
export const nested = {
  name: "expand-nested",
  source: "{{D0}}",
  templates: Object.fromEntries(
    Array.from({ length: depth }, (_, index) => [
      `Template:D${index}`,
      index === depth - 1 ? "end" : `{{D${index + 1}}}`,
    ]),
  ),
  expectedSource: "end",
  limits: { batches: depth, finalCalls: depth, maxEvaluated: depth },
};

// 每个比较键单独等待模板，后续的独立函数至多额外探测一遍。
const count = 80;
const indices = Array.from({ length: count }, (_, index) => index);
const templates = Object.fromEntries(indices.map((i) => [`Template:K${i}`, "no"]));
const keys = indices.map((i) => `{{K${i}}}`).join("|");
const suffix = indices.map((i) => `{{uc:t${i}}}`).join("");
const selection = `{{#switch:yes|${keys}|x={{Unused}}|#default=ok}}`;
const source = selection + suffix;
const expectedSource = "ok" + indices.map((i) => `T${i}`).join("");

export const expansionWork = [
  nested,
  {
    name: "expand-switch-page",
    source,
    templates,
    expectedSource,
    limits: { batches: count, finalCalls: 2 * count + 1, maxEvaluated: 3 * count + 1 },
  },
  {
    name: "expand-switch-template",
    source: "{{T|{{Unused}}}}",
    templates: { ...templates, "Template:T": source },
    expectedSource,
    limits: { batches: count + 1, finalCalls: 2 * count + 2, maxEvaluated: 3 * count + 2 },
  },
  {
    name: "expand-switch-pair",
    source: selection.repeat(2),
    templates,
    expectedSource: "okok",
    limits: { batches: count, finalCalls: 2 * count + 2, maxEvaluated: 2 * count + 4 },
  },
];
