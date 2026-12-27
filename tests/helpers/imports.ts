import ts from "typescript";

export interface ModuleReference {
  readonly specifier: string;
  readonly kind: "value" | "type";
}

/** 区分静态导入、重导出及字面量 import()、require() 的类型与值引用。 */
export function moduleReferences(fileName: string, code: string): ModuleReference[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const references: ModuleReference[] = [];
  const add = (specifier: ts.Expression | undefined, kind: "value" | "type"): void => {
    if (specifier && ts.isStringLiteralLike(specifier)) {
      references.push({ specifier: specifier.text, kind });
    }
  };

  const visit = (node: ts.Node): void => {
    // verbatimModuleSyntax 会为仅在花括号内标注 type 的语句保留空导入或空重导出。
    if (ts.isImportDeclaration(node)) {
      add(node.moduleSpecifier, node.importClause?.isTypeOnly ? "type" : "value");
      return;
    }
    if (ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier, node.isTypeOnly ? "type" : "value");
      return;
    }
    if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      if (ts.isLiteralTypeNode(argument)) {
        add(argument.literal, "type");
      }
      return;
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node.isTypeOnly ? "type" : "value");
      return;
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      add(node.arguments[0], "value");
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return references;
}
