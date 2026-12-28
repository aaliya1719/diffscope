import * as ts from "typescript";
import {
  extractSymbolsFromSource,
  getScriptKind,
} from "@/lib/analysis/symbols/extract";
import type { ExtractedSymbol } from "@/lib/analysis/symbols/types";
import type { DependencyRelationshipType } from "@/lib/analysis/dependencies/types";

const MAX_AST_NODES = 100_000;
const MAX_AST_DEPTH = 64;

export type ParsedImportBinding = {
  specifier: string;
  relationship: DependencyRelationshipType;
  importedName: string | null;
  localName: string | null;
  line: number;
  column: number;
};

export type ParsedReexport = {
  specifier: string;
  exportedName: string | null; // null for `export * from`
  targetName: string | null; // null for `export * from`
  isNamespaceReexport: boolean;
  line: number;
  column: number;
};

export type ParsedDynamicImport = {
  specifier: string | null;
  line: number;
  column: number;
};

export type SymbolUsageSite = {
  localName: string;
  memberName: string | null; // non-null for `ns.memberName`
  isDynamicMemberAccess: boolean;
  line: number;
  column: number;
  enclosingSymbolId: string | null;
  enclosingSymbolName: string | null;
};

export type ParsedModuleInfo = {
  filePath: string;
  supported: boolean;
  truncated: boolean;
  hasSyntaxErrors: boolean;
  imports: ParsedImportBinding[];
  reexports: ParsedReexport[];
  dynamicImports: ParsedDynamicImport[];
  localExportAliases: Map<string, string[]>;
  defaultExportLocalName: string | null;
  usages: SymbolUsageSite[];
  symbols: ExtractedSymbol[];
};

function getLineAndCol(
  pos: number,
  sourceFile: ts.SourceFile,
): { line: number; column: number } {
  const lc = sourceFile.getLineAndCharacterOfPosition(pos);
  return { line: lc.line + 1, column: lc.character + 1 };
}

function findEnclosingSymbol(
  line: number,
  symbols: ExtractedSymbol[],
): ExtractedSymbol | null {
  let best: ExtractedSymbol | null = null;
  for (const sym of symbols) {
    if (line >= sym.startLine && line <= sym.endLine) {
      if (
        !best ||
        sym.endLine - sym.startLine < best.endLine - best.startLine
      ) {
        best = sym;
      }
    }
  }
  return best;
}

function isDeclarationIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (
    ts.isImportClause(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent)
  ) {
    return true;
  }
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return true;
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return true;
  }
  if (ts.isQualifiedName(parent) && parent.right === node) {
    return true;
  }
  return false;
}

function collectScopeBindings(
  node: ts.Node,
  bindings: Set<string>,
): void {
  if (ts.isBlock(node) || ts.isSourceFile(node)) {
    for (const stmt of node.statements) {
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) bindings.add(decl.name.text);
        }
      } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
        bindings.add(stmt.name.text);
      } else if (ts.isClassDeclaration(stmt) && stmt.name) {
        bindings.add(stmt.name.text);
      }
    }
  }
  if (ts.isFunctionLike(node)) {
    for (const param of node.parameters) {
      if (ts.isIdentifier(param.name)) bindings.add(param.name.text);
    }
  }
}

export function parseModuleInfo(
  filePath: string,
  content: string,
): ParsedModuleInfo {
  const scriptKind = getScriptKind(filePath);
  if (!scriptKind) {
    return {
      filePath,
      supported: false,
      truncated: false,
      hasSyntaxErrors: false,
      imports: [],
      reexports: [],
      dynamicImports: [],
      localExportAliases: new Map(),
      defaultExportLocalName: null,
      usages: [],
      symbols: [],
    };
  }

  const extraction = extractSymbolsFromSource(filePath, content);
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const imports: ParsedImportBinding[] = [];
  const reexports: ParsedReexport[] = [];
  const dynamicImports: ParsedDynamicImport[] = [];
  const localExportAliases = new Map<string, string[]>();
  let defaultExportLocalName: string | null = null;
  const importedLocalNames = new Set<string>();
  const namespaceLocalNames = new Set<string>();

  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const specifier = stmt.moduleSpecifier.text;
      const { line, column } = getLineAndCol(stmt.getStart(sourceFile), sourceFile);
      const clause = stmt.importClause;

      if (!clause) {
        imports.push({
          specifier,
          relationship: "side-effect-import",
          importedName: null,
          localName: null,
          line,
          column,
        });
        continue;
      }

      const isClauseTypeOnly = clause.isTypeOnly;

      if (clause.name) {
        const localName = clause.name.text;
        importedLocalNames.add(localName);
        imports.push({
          specifier,
          relationship: isClauseTypeOnly ? "type-import" : "default-import",
          importedName: "default",
          localName,
          line,
          column,
        });
      }

      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          const localName = clause.namedBindings.name.text;
          importedLocalNames.add(localName);
          namespaceLocalNames.add(localName);
          imports.push({
            specifier,
            relationship: isClauseTypeOnly ? "type-import" : "namespace-import",
            importedName: "*",
            localName,
            line,
            column,
          });
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const spec of clause.namedBindings.elements) {
            const localName = spec.name.text;
            const importedName = (spec.propertyName ?? spec.name).text;
            const specPos = getLineAndCol(spec.getStart(sourceFile), sourceFile);
            importedLocalNames.add(localName);
            imports.push({
              specifier,
              relationship:
                isClauseTypeOnly || spec.isTypeOnly
                  ? "type-import"
                  : "named-import",
              importedName,
              localName,
              line: specPos.line,
              column: specPos.column,
            });
          }
        }
      }
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      const { line, column } = getLineAndCol(stmt.getStart(sourceFile), sourceFile);
      if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const specifier = stmt.moduleSpecifier.text;
        if (!stmt.exportClause) {
          reexports.push({
            specifier,
            exportedName: null,
            targetName: null,
            isNamespaceReexport: false,
            line,
            column,
          });
        } else if (ts.isNamespaceExport(stmt.exportClause)) {
          reexports.push({
            specifier,
            exportedName: stmt.exportClause.name.text,
            targetName: "*",
            isNamespaceReexport: true,
            line,
            column,
          });
        } else if (ts.isNamedExports(stmt.exportClause)) {
          for (const spec of stmt.exportClause.elements) {
            const specPos = getLineAndCol(spec.getStart(sourceFile), sourceFile);
            reexports.push({
              specifier,
              exportedName: spec.name.text,
              targetName: (spec.propertyName ?? spec.name).text,
              isNamespaceReexport: false,
              line: specPos.line,
              column: specPos.column,
            });
          }
        }
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const spec of stmt.exportClause.elements) {
          const localName = (spec.propertyName ?? spec.name).text;
          const exportedName = spec.name.text;
          const existing = localExportAliases.get(localName) ?? [];
          existing.push(exportedName);
          localExportAliases.set(localName, existing);
        }
      }
      continue;
    }

    if (
      ts.isExportAssignment(stmt) &&
      !stmt.isExportEquals &&
      ts.isIdentifier(stmt.expression)
    ) {
      defaultExportLocalName = stmt.expression.text;
    }
  }

  const usages: SymbolUsageSite[] = [];
  let visitedNodes = 0;
  let truncated = extraction.truncatedTraversal;

  const visit = (
    node: ts.Node,
    shadowed: Set<string>,
    depth: number,
  ): void => {
    visitedNodes += 1;
    if (visitedNodes > MAX_AST_NODES || depth > MAX_AST_DEPTH) {
      truncated = true;
      return;
    }

    let nextShadowed = shadowed;
    if (
      depth > 0 &&
      (ts.isBlock(node) || ts.isFunctionLike(node))
    ) {
      const locals = new Set<string>();
      collectScopeBindings(node, locals);
      if (locals.size > 0) {
        nextShadowed = new Set(shadowed);
        for (const local of locals) nextShadowed.add(local);
      }
    }

    // Dynamic import(...)
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const { line, column } = getLineAndCol(node.getStart(sourceFile), sourceFile);
      const arg = node.arguments[0];
      dynamicImports.push({
        specifier: arg && ts.isStringLiteral(arg) ? arg.text : null,
        line,
        column,
      });
    }

    // Namespace member access: ns.foo
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaceLocalNames.has(node.expression.text) &&
      !nextShadowed.has(node.expression.text)
    ) {
      const { line, column } = getLineAndCol(node.getStart(sourceFile), sourceFile);
      const enclosing = findEnclosingSymbol(line, extraction.symbols);
      usages.push({
        localName: node.expression.text,
        memberName: node.name.text,
        isDynamicMemberAccess: false,
        line,
        column,
        enclosingSymbolId: enclosing?.id ?? null,
        enclosingSymbolName: enclosing?.name ?? null,
      });
      return;
    }

    // Dynamic namespace access: ns[expr]
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaceLocalNames.has(node.expression.text) &&
      !nextShadowed.has(node.expression.text)
    ) {
      const { line, column } = getLineAndCol(node.getStart(sourceFile), sourceFile);
      const enclosing = findEnclosingSymbol(line, extraction.symbols);
      usages.push({
        localName: node.expression.text,
        memberName: null,
        isDynamicMemberAccess: true,
        line,
        column,
        enclosingSymbolId: enclosing?.id ?? null,
        enclosingSymbolName: enclosing?.name ?? null,
      });
    }

    if (
      ts.isIdentifier(node) &&
      importedLocalNames.has(node.text) &&
      !nextShadowed.has(node.text) &&
      !isDeclarationIdentifier(node)
    ) {
      const { line, column } = getLineAndCol(node.getStart(sourceFile), sourceFile);
      const enclosing = findEnclosingSymbol(line, extraction.symbols);
      usages.push({
        localName: node.text,
        memberName: null,
        isDynamicMemberAccess: namespaceLocalNames.has(node.text),
        line,
        column,
        enclosingSymbolId: enclosing?.id ?? null,
        enclosingSymbolName: enclosing?.name ?? null,
      });
    }

    ts.forEachChild(node, (child) => {
      if (!truncated) visit(child, nextShadowed, depth + 1);
    });
  };

  visit(sourceFile, new Set<string>(), 0);

  return {
    filePath,
    supported: true,
    truncated,
    hasSyntaxErrors: extraction.hasSyntaxErrors,
    imports,
    reexports,
    dynamicImports,
    localExportAliases,
    defaultExportLocalName,
    usages,
    symbols: extraction.symbols,
  };
}
