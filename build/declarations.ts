import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";
import type { Rolldown } from "tsdown";
import { entries } from "./entries.ts";

const sourceRoot = resolve("src");
const outputRoot = resolve("dist/types");

function moduleReference(node: ts.Node): ts.StringLiteral | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      ? node.moduleSpecifier
      : undefined;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return ts.isStringLiteral(node.argument.literal) ? node.argument.literal : undefined;
  }
  return undefined;
}

function declarationPath(source: string): string {
  const path = relative(sourceRoot, source);
  if (path.startsWith(`..${sep}`) || path === "..") {
    throw new Error(`Declaration source must be inside src: ${source}`);
  }
  return resolve(outputRoot, path.replace(/\.tsx?$/u, ".d.ts"));
}

/**
 * ESM/CJS 入口重导出同一声明图，共享类型符号身份。
 * `WikitextNodeMap` 仅通过直接指向注册表的 `/ast-types` 入口扩展。
 */
export function declarations(): Rolldown.Plugin {
  return {
    name: "wikitext-declarations",
    buildStart() {
      const configPath = resolve("tsconfig.build.json");
      const config = ts.readConfigFile(configPath, ts.sys.readFile);
      if (config.error)
        throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath), {
        rootDir: sourceRoot,
        outDir: outputRoot,
      });
      const program = ts.createProgram(parsed.fileNames, parsed.options);
      for (const file of program.getSourceFiles()) {
        const path = resolve(file.fileName);
        if (path.startsWith(sourceRoot + sep)) this.addWatchFile(path);
      }
      this.addWatchFile(configPath);
      this.addWatchFile(resolve("tsconfig.json"));

      const emitted = new Map<string, string>();
      const transform: ts.TransformerFactory<ts.SourceFile | ts.Bundle> = (context) => {
        return (source) => {
          if (!ts.isSourceFile(source)) throw new Error("Declaration bundles are not supported");
          const visit: ts.Visitor = (node) => {
            const reference = moduleReference(node);
            if (reference) {
              const resolved = ts.resolveModuleName(
                reference.text,
                source.fileName,
                parsed.options,
                ts.sys,
              ).resolvedModule;
              if (resolved && !resolved.isExternalLibraryImport) {
                const target = declarationPath(resolved.resolvedFileName).replace(
                  /\.d\.ts$/u,
                  ".js",
                );
                let specifier = relative(
                  dirname(declarationPath(source.fileName)),
                  target,
                ).replaceAll(sep, "/");
                if (!specifier.startsWith(".")) specifier = `./${specifier}`;
                const replace: ts.Visitor = (child) =>
                  child === reference
                    ? context.factory.createStringLiteral(specifier)
                    : ts.visitEachChild(child, replace, context);
                return ts.visitEachChild(node, replace, context);
              }
              if (!resolved && reference.text.startsWith(".")) {
                throw new Error(
                  `Unresolved declaration reference: ${source.fileName}: ${reference.text}`,
                );
              }
            }
            return ts.visitEachChild(node, visit, context);
          };
          return ts.visitNode(source, visit) as ts.SourceFile;
        };
      };
      const result = program.emit(
        undefined,
        (file, text) => emitted.set(resolve(file), text),
        undefined,
        true,
        { afterDeclarations: [transform] },
      );
      const diagnostics = [
        ...parsed.errors,
        ...ts.getPreEmitDiagnostics(program),
        ...result.diagnostics,
      ];
      if (result.emitSkipped || diagnostics.length) {
        throw new Error(
          ts.formatDiagnosticsWithColorAndContext(diagnostics, {
            getCurrentDirectory: ts.sys.getCurrentDirectory,
            getCanonicalFileName: (file) => file,
            getNewLine: () => "\n",
          }),
        );
      }

      const reachable = new Set<string>();
      const publish = (file: string): void => {
        if (reachable.has(file)) return;
        const text = emitted.get(file);
        if (text === undefined) throw new Error(`Missing declaration: ${file}`);
        reachable.add(file);
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node): void => {
          const reference = moduleReference(node);
          if (reference?.text.startsWith(".")) {
            publish(resolve(dirname(file), reference.text.replace(/\.js$/u, ".d.ts")));
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
        this.emitFile({
          type: "asset",
          fileName: relative(resolve("dist"), file).replaceAll(sep, "/"),
          source: text,
        });
      };
      for (const entry of entries) {
        if (entry.kind === "style") continue;
        const file = declarationPath(resolve(entry.source));
        publish(file);
        if (entry.kind === "types") continue;
        const source = program.getSourceFile(resolve(entry.source));
        const symbol = source && program.getTypeChecker().getSymbolAtLocation(source);
        if (
          !symbol ||
          program
            .getTypeChecker()
            .getExportsOfModule(symbol)
            .some((item) => item.name === "default")
        ) {
          throw new Error(`Public entries must use named exports: ${entry.source}`);
        }
        const specifier = relative(resolve("dist"), file)
          .replaceAll(sep, "/")
          .replace(/\.d\.ts$/u, ".js");
        for (const extension of ["d.ts", "d.cts"]) {
          this.emitFile({
            type: "asset",
            fileName: `${entry.name}.${extension}`,
            source: `export * from "./${specifier}";\n`,
          });
        }
      }
      // 共享图使用 CJS 声明语义；ESM 门面仍由包根的 type: module 标识。
      this.emitFile({
        type: "asset",
        fileName: "types/package.json",
        source: '{"type":"commonjs"}\n',
      });
    },
  };
}
