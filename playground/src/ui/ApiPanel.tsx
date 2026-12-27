import { useMemo } from "react";
import type { WikitextParsedSnapshot, WikitextNode } from "react-wikitext/ast";
import {
  findNodeById,
  getFileParameters,
  getSourceText,
  getTemplateParameters,
  toPlainText,
} from "react-wikitext/query";
import {
  sanitizeHref,
  sanitizedAttributesToProps,
  type WikitextRenderSnapshot,
} from "react-wikitext/hast";
import { CopyButton } from "./CopyButton";

interface ApiPanelProps {
  document?: WikitextParsedSnapshot;
  prepared?: WikitextRenderSnapshot;
  node?: WikitextNode;
  onSelect: (node: WikitextNode) => void;
}

function selectedPayload(document: WikitextParsedSnapshot, node: WikitextNode) {
  switch (node.type) {
    case "template":
    case "parserFunction": {
      return {
        helper: "getTemplateParameters",
        name: node.type === "template" ? node.displayName : node.name,
        parameters: getTemplateParameters(node).map(
          ({ name, anonymous, index, node: parameter }) => ({
            name,
            anonymous,
            index,
            value: toPlainText(parameter),
          }),
        ),
      };
    }
    case "argument": {
      return {
        helper: "argument",
        name: node.name,
        value: toPlainText(node),
      };
    }
    case "file": {
      const data = getFileParameters(node);
      return {
        helper: "getFileParameters",
        name: data.name,
        caption: data.caption,
        alt: data.alt,
        link: data.link,
        sanitizedLink:
          data.link === undefined ? undefined : sanitizeHref(data.link, { allowRelative: true }),
        lang: data.lang,
        page: data.page,
        className: data.className,
        upright: data.upright,
        width: data.width,
        height: data.height,
        format: data.format,
        alignment: data.alignment,
        verticalAlignment: data.verticalAlignment,
        border: data.border,
        parameters: data.parameters.map((parameter) => ({
          name: parameter.name,
          value: parameter.value,
          explicit: parameter.explicit,
        })),
      };
    }
    case "link": {
      const external = node.kind !== "internal";
      return {
        helper: external ? "sanitizeHref" : "link fields",
        kind: node.kind,
        target: node.target,
        page: node.page,
        fragment: node.fragment,
        sanitizedHref: sanitizeHref(node.target, { allowRelative: !external }),
      };
    }
    case "htmlElement": {
      return {
        helper: "sanitizedAttributesToProps",
        tag: node.tag,
        rawAttributes: node.attributes,
        reactAttributes: sanitizedAttributesToProps(node.attributes),
      };
    }
    default:
      break;
  }
  return {
    helper: "toPlainText",
    text: toPlainText(node).slice(0, 500),
    source: getSourceText(document, node).slice(0, 500),
  };
}

export function ApiPanel({ document, prepared, node, onSelect }: ApiPanelProps) {
  const payload = useMemo(() => {
    if (!document || !node) {
      return undefined;
    }
    const base = {
      node: {
        id: node.id,
        type: node.type,
        sourceId: node.origin?.sourceId,
        start: node.origin?.start,
        end: node.origin?.end,
      },
    };
    try {
      return { ...base, ...selectedPayload(document, node) };
    } catch (error) {
      return {
        ...base,
        helper: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }, [document, node]);

  const json = payload ? JSON.stringify(payload, null, 2) : "";

  return (
    <div className="pg-api" data-testid="pg-api">
      <section>
        <h3>标题（prepared.headings）</h3>
        {!prepared ? (
          <p className="pg-note">等待准备渲染文档。</p>
        ) : prepared.headings.length === 0 ? (
          <p className="pg-note">当前文档没有标题。</p>
        ) : (
          <table className="pg-api__table">
            <thead>
              <tr>
                <th scope="col">级别</th>
                <th scope="col">文本</th>
                <th scope="col">id</th>
              </tr>
            </thead>
            <tbody>
              {prepared.headings.map((heading) => {
                const headingNode = findNodeById(prepared.ast, heading.nodeId);
                return (
                  <tr key={heading.nodeId}>
                    <td>{heading.level}</td>
                    <td>
                      <button
                        type="button"
                        className="pg-api__select"
                        onClick={() => {
                          if (headingNode) {
                            onSelect(headingNode);
                          }
                        }}
                      >
                        {heading.text || "（空标题）"}
                      </button>
                    </td>
                    <td>
                      <code>{heading.id ?? "—"}</code>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h3>选中节点</h3>
        {!document ? (
          <p className="pg-note">等待解析。</p>
        ) : !node ? (
          <p className="pg-note">在 AST 树或标题列表中选择节点。</p>
        ) : (
          <>
            <div className="pg-api__toolbar">
              <span className="pg-note">
                {node.id} · {node.type} · {payload?.helper}
              </span>
              <CopyButton text={json} label="复制 JSON" />
            </div>
            <pre className="pg-code" data-testid="pg-api-json">
              <code>{json}</code>
            </pre>
          </>
        )}
      </section>
    </div>
  );
}
