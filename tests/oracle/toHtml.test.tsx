import { decodeHTML } from "entities";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WikitextView } from "@/view";
import { oracleHtml, prepare } from "../helpers/parse";

function tagSequence(html: string): string[] {
  return (html.match(/<\/?([a-z0-9]+)[^>]*>/giu) ?? [])
    .map((tag) =>
      tag
        .replace(/^<\//u, "<")
        .replace(/^</u, "")
        .replace(/[^a-z0-9].*$/iu, "")
        .toLowerCase(),
    )
    .map((tag) => (tag === "em" ? "i" : tag === "strong" ? "b" : tag));
}

function textContent(html: string): string {
  return decodeHTML(html.replace(/<[^>]*>/gu, " "))
    .replace(/\s+/gu, " ")
    .trim();
}

function browserHtml(source: string): string {
  const rendered = renderToStaticMarkup(
    <WikitextView
      snapshot={prepare(source, {
        resolveLink: (request) => ({ href: `/wiki/${request.target}` }),
      })}
      idPrefix=""
    />,
  );
  return rendered.replace(/^<div class="wikitext-view">/u, "").replace(/<\/div>$/u, "");
}

describe("toHtml oracle for structure-stable fixtures", () => {
  const fixtures = [
    "''italic'' '''bold''' with '''''both'''''",
    "a\n\nb",
    "a\n\n\nb",
    "a\n\n\n\nb",
    "\n\nb",
    "a\n\n\n",
    "a\n\n\n\n\nb",
    "a\n\n<!--c-->\n\nb",
    "a\n__NOTOC__\n\n\nb",
    "[[A|label]] and [https://example.com text]",
    " foo\n bar",
    "a\n foo\nb",
    " foo\n \n bar",
    " foo\n\t\n bar",
    " foo\n\t<!--c-->\n bar",
    "<!-- c --> foo",
    " {| \n|a\n|}",
    "a\n {| \n|b\n|}",
    "* a\n {| \n|b\n|}",
    '{| class="wikitable"\n| a\nb\nc\n|}',
    "{|\n! h\nb\n|}",
    "{|\n| a\n\nb\n|}",
    "{|\n| a\n* x\n* y\n|}",
    "{|\n| a\n b\nc\n|}",
    "{|\n| a\n pre\n|}",
  ];

  for (const source of fixtures) {
    it(`matches normalized structure for ${JSON.stringify(source)}`, () => {
      const expected = oracleHtml(source);
      const actual = browserHtml(source);
      expect(tagSequence(actual)).toEqual(tagSequence(expected));
      expect(textContent(actual)).toBe(textContent(expected));
    });
  }
});
