import { describe, expect, it } from "vitest";
import {
  findNodeById,
  flattenNodes,
  getFileParameters,
  isNodeType,
  toPlainText,
} from "react-wikitext/ast";
import { createMediaWikiConfig, type ParserConfig } from "react-wikitext/configs";
import { parse, renderViewWithConfig } from "../helpers/parse";

function fileNode(source: string, config?: ParserConfig) {
  const document = parse(source, { config });
  const node = flattenNodes(document.ast).find((candidate) => isNodeType(candidate, "file"));
  expect(node).toBeDefined();
  return { document, file: node! };
}

describe("getFileParameters", () => {
  it("parses explicit keys, dimensions, format, and alignment", () => {
    const source =
      "[[File:X.png|thumb|left|200x100px|alt=Alt text|lang=zh|page=2|class=foo|upright=1.2|link=Target|First|Last]]";
    const { file } = fileNode(source);
    const parameters = getFileParameters(file);
    expect(parameters).toMatchObject({
      name: "X.png",
      alt: "Alt text",
      lang: "zh",
      page: "2",
      className: "foo",
      upright: 1.2,
      link: "Target",
      width: 200,
      height: 100,
      format: "thumbnail",
      alignment: "left",
      caption: "Last",
    });
  });

  it("uses the matched option value and canonical site namespace throughout rendering", () => {
    const config = createMediaWikiConfig({
      namespaces: { 6: "站点 文件", 10: "站点 模板" },
      nsid: { 附件: 6 },
      img: { $1dots: "width", "说明 $1": "alt", $1页: "page" },
    });
    const source = "[[附件:a.pdf|upright 2|page 3|4页|120dots|说明 a=b|link=|thumb]]";
    const { ast } = parse(source + "{{Infobox}}", { config });
    const nodes = flattenNodes(ast);
    const file = nodes.find((node) => isNodeType(node, "file"))!;
    expect(getFileParameters(file)).toMatchObject({
      name: "A.pdf",
      upright: 2,
      page: "4",
      width: 120,
      alt: "a=b",
      link: "",
      format: "thumbnail",
    });
    expect(file.parameters.map(({ value, explicit }) => [value, explicit])).toEqual([
      ["2", false],
      ["3", false],
      ["4", false],
      ["120", false],
      ["a=b", false],
      ["", true],
      ["thumb", false],
    ]);
    expect(nodes.find((node) => node.type === "template")).toMatchObject({
      name: "站点_模板:Infobox",
      displayName: "Infobox",
    });
    const requests: unknown[] = [];
    renderViewWithConfig(
      source + "\n<gallery>b.png|说明 c=d</gallery>",
      config,
      {},
      {
        resolveImage(request) {
          requests.push(request);
          return { src: "https://example.com/file.png" };
        },
      },
    );
    expect(requests).toMatchObject([
      { name: "A.pdf", width: 120, alt: "a=b" },
      { name: "B.png", alt: "c=d" },
    ]);
  });

  it("preserves the original unit and the entire nested option value", () => {
    const { file } = fileNode("[[File:a.png|240px|alt=x{{T|a=b}}y]]");
    expect(file.parameters).toMatchObject([
      { value: "240px", explicit: false },
      { value: "x{{T|a=b}}y", explicit: true },
    ]);
  });

  it("supports height-only sizes", () => {
    const { file } = fileNode("[[File:X.png|x200px]]");
    const parameters = getFileParameters(file);
    expect(parameters.height).toBe(200);
    expect(parameters.width).toBeUndefined();
  });

  it("drops zero dimensions and keeps the valid ones", () => {
    const widthOnly = fileNode("[[File:X.png|200x0px]]").file;
    expect(getFileParameters(widthOnly).width).toBe(200);
    expect(getFileParameters(widthOnly).height).toBeUndefined();

    const heightOnly = fileNode("[[File:X.png|0x300px]]").file;
    expect(getFileParameters(heightOnly).height).toBe(300);
    expect(getFileParameters(heightOnly).width).toBeUndefined();
  });

  it("treats fully invalid sizes as caption text", () => {
    const { file } = fileNode("[[File:X.png|0px]]");
    const parameters = getFileParameters(file);
    expect(parameters.width).toBeUndefined();
    expect(parameters.height).toBeUndefined();
    expect(parameters.caption).toBe("0px");
  });

  it("keeps malformed widths with long spaces as captions and accepts spaces before a unit", () => {
    const spaces = " ".repeat(32_000);
    const { file } = fileNode("[[File:A.png|width=30" + spaces + "abc|45" + spaces + "px]]");
    expect(getFileParameters(file)).toMatchObject({
      width: 45,
      caption: "width=30" + spaces + "abc",
    });
  });

  it("accepts localized px suffixes", () => {
    const config = createMediaWikiConfig({ img: { $1像素: "width" } });
    const { file } = fileNode("[[File:X.png|200像素]]", config);
    expect(getFileParameters(file).width).toBe(200);
  });

  it("uses the last unnamed parameter as caption", () => {
    const { file } = fileNode("[[File:X.png|First|Last]]");
    expect(getFileParameters(file).caption).toBe("Last");
  });

  it("does not leak the caption= key into the caption", () => {
    const { file } = fileNode("[[File:X.png|thumb|Unnamed|caption=Cap text]]");
    const parameters = getFileParameters(file);
    expect(parameters.caption).toBe("Cap text");
    expect(parameters.caption).not.toContain("caption=");
    expect(toPlainText(file)).toBe("X.png");
  });

  it("keeps captions without parameters empty", () => {
    const { document, file } = fileNode("[[File:X.png]]");
    const parameters = getFileParameters(file);
    expect(parameters.caption).toBeUndefined();
    expect(parameters.captionNodes).toEqual([]);
    expect(parameters.border).toBe(false);
    expect(findNodeById(document.ast, file.id)).toBe(file);
  });
});
