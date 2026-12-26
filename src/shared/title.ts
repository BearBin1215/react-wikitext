import type { WikitextLink } from "../ast/model";
import { decodeLinkTarget, isExternalHref } from "./url";

/** 在解码后的页名上检查，不限制片段中的编码标点。 */
export const INVALID_TITLE_TEXT = /[\p{Cc}[\]{}<>|]|%[\da-f]{2}|~~~/iu;
export const RELATIVE_TITLE_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/u;

/** 空目标禁用导航。缺失或无效目标沿用所在容器的默认行为。 */
export function fileLinkRequest(
  value: string | undefined,
): Pick<WikitextLink, "kind" | "target" | "page" | "fragment"> | undefined | null {
  if (value === undefined) return undefined;
  if (value === "") return null;
  if (value.startsWith("//") || isExternalHref(value)) return { kind: "external", target: value };
  const target = decodeLinkTarget(value).replace(/^:/u, "");
  const hash = target.indexOf("#");
  const page = hash < 0 ? target : target.slice(0, hash);
  const fragment = hash < 0 ? "" : target.slice(hash + 1);
  if (target.startsWith(":") || INVALID_TITLE_TEXT.test(page)) return undefined;
  const normalized = page.replaceAll("_", " ").trim();
  if ((!normalized && !fragment) || RELATIVE_TITLE_SEGMENT.test(normalized)) return undefined;
  return {
    kind: "internal",
    target,
    ...(page ? { page } : {}),
    ...(fragment ? { fragment } : {}),
  };
}
