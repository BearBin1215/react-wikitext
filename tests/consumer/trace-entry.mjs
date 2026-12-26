import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";

function staticSpecifiers(fileName, code) {
  const sourceFile = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const specifiers = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        specifiers.push(node.moduleSpecifier.text);
      }
      return;
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteral(argument)) {
        specifiers.push(argument.text);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specifiers;
}

export function traceEntry(entryFile) {
  const distDir = dirname(entryFile);
  const files = new Set();
  const external = new Set();
  const pending = [entryFile];
  while (pending.length > 0) {
    const file = pending.pop();
    if (files.has(file)) {
      continue;
    }
    files.add(file);
    for (const specifier of staticSpecifiers(file, readFileSync(file, "utf8"))) {
      if (!specifier.startsWith(".")) {
        external.add(specifier);
        continue;
      }
      const resolved = resolve(dirname(file), specifier);
      if (resolved.startsWith(distDir)) {
        pending.push(resolved);
      }
    }
  }
  return { files: [...files], external: [...external] };
}
