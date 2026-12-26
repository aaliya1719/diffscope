import * as ts from "typescript";
import type {
  ExtractedSymbol,
  ExtractionResult,
  SymbolExportKind,
  SymbolKind,
} from "@/lib/analysis/symbols/types";

const MAX_AST_NODES = 100_000;
const MAX_AST_DEPTH = 64;

const printer = ts.createPrinter({
  removeComments: true,
  newLine: ts.NewLineKind.LineFeed,
});

export function getScriptKind(filePath: string): ts.ScriptKind | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".ts")) return ts.ScriptKind.TS;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".js")) return ts.ScriptKind.JS;
  return null;
}

function getParseDiagnosticsCount(sourceFile: ts.SourceFile): number {
  const internal = sourceFile as ts.SourceFile & {
    parseDiagnostics?: readonly ts.Diagnostic[];
  };
  return Array.isArray(internal.parseDiagnostics)
    ? internal.parseDiagnostics.length
    : 0;
}

function printNode(node: ts.Node, sourceFile: ts.SourceFile): string {
  try {
    return printer.printNode(ts.EmitHint.Unspecified, node, sourceFile).trim();
  } catch {
    return "";
  }
}

function getLineSpan(
  node: ts.Node,
  sourceFile: ts.SourceFile,
): { startLine: number; endLine: number } {
  const start = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  const endPos = Math.max(node.getStart(sourceFile), node.getEnd() - 1);
  const end = sourceFile.getLineAndCharacterOfPosition(endPos);
  return {
    startLine: start.line + 1,
    endLine: end.line + 1,
  };
}

function getHeaderEndLine(
  node: ts.Node,
  body: ts.Node | undefined,
  sourceFile: ts.SourceFile,
): number {
  if (!body) {
    return getLineSpan(node, sourceFile).endLine;
  }
  const bodyStart = body.getStart(sourceFile);
  const headerEndPos = Math.max(node.getStart(sourceFile), bodyStart);
  return sourceFile.getLineAndCharacterOfPosition(headerEndPos).line + 1;
}

function getExportKindFromModifiers(
  node: ts.Node,
): { exported: boolean; exportKind: SymbolExportKind } {
  if (!ts.canHaveModifiers(node)) {
    return { exported: false, exportKind: "none" };
  }
  const modifiers = ts.getModifiers(node);
  if (!modifiers || modifiers.length === 0) {
    return { exported: false, exportKind: "none" };
  }
  const hasExport = modifiers.some(
    (mod) => mod.kind === ts.SyntaxKind.ExportKeyword,
  );
  if (!hasExport) {
    return { exported: false, exportKind: "none" };
  }
  const hasDefault = modifiers.some(
    (mod) => mod.kind === ts.SyntaxKind.DefaultKeyword,
  );
  return {
    exported: true,
    exportKind: hasDefault ? "default" : "named",
  };
}

function containsJsx(node: ts.Node, depth = 0): boolean {
  if (depth > 24) return false;
  if (
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node)
  ) {
    return true;
  }
  let found = false;
  ts.forEachChild(node, (child) => {
    if (!found && containsJsx(child, depth + 1)) {
      found = true;
    }
  });
  return found;
}

function unwrapReactWrapper(
  expr: ts.Expression,
): {
  fn: ts.ArrowFunction | ts.FunctionExpression;
  isReactWrapper: boolean;
} | null {
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    return { fn: expr, isReactWrapper: false };
  }
  if (ts.isCallExpression(expr) && expr.arguments.length > 0) {
    const calleeText = expr.expression.getText();
    const isWrapper =
      calleeText === "memo" ||
      calleeText === "React.memo" ||
      calleeText === "forwardRef" ||
      calleeText === "React.forwardRef";
    if (isWrapper) {
      const firstArg = expr.arguments[0];
      if (ts.isArrowFunction(firstArg) || ts.isFunctionExpression(firstArg)) {
        return { fn: firstArg, isReactWrapper: true };
      }
    }
  }
  return null;
}

function classifyFunctionKind(
  name: string,
  fnNode: ts.FunctionLikeDeclarationBase,
  scriptKind: ts.ScriptKind,
  isReactWrapper = false,
): SymbolKind {
  const isPascalCase = /^[A-Z][A-Za-z0-9]*$/.test(name);
  const isJsxFile =
    scriptKind === ts.ScriptKind.TSX || scriptKind === ts.ScriptKind.JSX;
  if (isReactWrapper) return "component";
  if (isPascalCase && (isJsxFile || (fnNode.body && containsJsx(fnNode.body)))) {
    return "component";
  }
  return "function";
}

function formatFunctionSignature(
  node:
    | ts.FunctionDeclaration
    | ts.MethodDeclaration
    | ts.ConstructorDeclaration
    | ts.ArrowFunction
    | ts.FunctionExpression,
  sourceFile: ts.SourceFile,
): string {
  const parts: string[] = [];
  if (ts.canHaveModifiers(node)) {
    const mods = ts.getModifiers(node)
      ?.map((m) => m.getText(sourceFile))
      .filter((m) => m !== "export" && m !== "default");
    if (mods && mods.length > 0) parts.push(mods.join(" "));
  }
  if ("asteriskToken" in node && node.asteriskToken) {
    parts.push("*");
  }
  if ("typeParameters" in node && node.typeParameters?.length) {
    parts.push(
      `<${node.typeParameters.map((tp) => printNode(tp, sourceFile)).join(", ")}>`,
    );
  }
  parts.push(
    `(${node.parameters.map((p) => printNode(p, sourceFile)).join(", ")})`,
  );
  if ("type" in node && node.type) {
    parts.push(`: ${printNode(node.type, sourceFile)}`);
  }
  return parts.join(" ").trim();
}

function formatClassSignature(
  node: ts.ClassDeclaration | ts.ClassExpression,
  sourceFile: ts.SourceFile,
): string {
  const parts: string[] = [];
  const mods = ts.getModifiers(node)
    ?.map((m) => m.getText(sourceFile))
    .filter((m) => m !== "export" && m !== "default");
  if (mods && mods.length > 0) parts.push(mods.join(" "));
  if (node.name) parts.push(node.name.text);
  if (node.typeParameters?.length) {
    parts.push(
      `<${node.typeParameters.map((tp) => printNode(tp, sourceFile)).join(", ")}>`,
    );
  }
  if (node.heritageClauses?.length) {
    parts.push(
      node.heritageClauses.map((h) => printNode(h, sourceFile)).join(" "),
    );
  }
  return parts.join(" ").trim();
}

function formatClassNonMethodBody(
  node: ts.ClassDeclaration | ts.ClassExpression,
  sourceFile: ts.SourceFile,
): string {
  const nonMethodMembers: string[] = [];
  for (const member of node.members) {
    if (
      ts.isMethodDeclaration(member) ||
      ts.isConstructorDeclaration(member) ||
      ts.isGetAccessorDeclaration(member) ||
      ts.isSetAccessorDeclaration(member)
    ) {
      continue;
    }
    if (
      ts.isPropertyDeclaration(member) &&
      member.initializer &&
      (ts.isArrowFunction(member.initializer) ||
        ts.isFunctionExpression(member.initializer))
    ) {
      continue;
    }
    nonMethodMembers.push(printNode(member, sourceFile));
  }
  return nonMethodMembers.join("\n");
}

class ScopeIdAllocator {
  private readonly counts = new Map<string, number>();

  allocate(parentId: string | null, kind: SymbolKind, name: string): string {
    const base = parentId ? `${parentId}.${kind}:${name}` : `${kind}:${name}`;
    const count = (this.counts.get(base) ?? 0) + 1;
    this.counts.set(base, count);
    return count === 1 ? base : `${base}#${count}`;
  }
}

export function extractSymbolsFromSource(
  filePath: string,
  content: string,
): ExtractionResult {
  const scriptKind = getScriptKind(filePath);
  if (!scriptKind) {
    return {
      supported: false,
      symbols: [],
      hasSyntaxErrors: false,
      syntaxErrorCount: 0,
      truncatedTraversal: false,
      uncertainties: ["unsupported-language"],
    };
  }

  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const syntaxErrorCount = getParseDiagnosticsCount(sourceFile);
  const hasSyntaxErrors = syntaxErrorCount > 0;
  const uncertainties: string[] = [];
  if (hasSyntaxErrors) {
    uncertainties.push("syntax-errors-detected");
  }

  const symbols: ExtractedSymbol[] = [];
  const allocator = new ScopeIdAllocator();
  const namedExports = new Set<string>();
  const defaultExports = new Set<string>();
  let visitedNodes = 0;
  let truncatedTraversal = false;

  const trackNode = (depth: number): boolean => {
    visitedNodes += 1;
    if (visitedNodes > MAX_AST_NODES || depth > MAX_AST_DEPTH) {
      truncatedTraversal = true;
      return false;
    }
    return true;
  };

  const visitStatements = (
    statements: readonly ts.Statement[],
    parentId: string | null,
    parentName: string | null,
    depth: number,
  ) => {
    if (!trackNode(depth)) return;

    for (let i = 0; i < statements.length; i += 1) {
      if (truncatedTraversal) return;
      const stmt = statements[i];
      if (!trackNode(depth + 1)) return;

      // Handle consecutive overloaded FunctionDeclarations
      if (ts.isFunctionDeclaration(stmt)) {
        const name = stmt.name?.text ?? "(default export)";
        const isAnonymous = !stmt.name;
        const overloads: ts.FunctionDeclaration[] = [stmt];
        if (!stmt.body && stmt.name) {
          while (i + 1 < statements.length) {
            const next = statements[i + 1];
            if (
              ts.isFunctionDeclaration(next) &&
              next.name?.text === stmt.name.text
            ) {
              overloads.push(next);
              i += 1;
              if (next.body) break;
            } else {
              break;
            }
          }
        }

        const impl = overloads.find((o) => o.body) ?? overloads[overloads.length - 1];
        const firstSpan = getLineSpan(overloads[0], sourceFile);
        const lastSpan = getLineSpan(impl, sourceFile);
        const headerEndLine = getHeaderEndLine(impl, impl.body, sourceFile);
        const kind = classifyFunctionKind(name, impl, scriptKind);
        const { exported, exportKind } = getExportKindFromModifiers(overloads[0]);
        const id = allocator.allocate(parentId, kind, name);

        symbols.push({
          id,
          name,
          kind,
          filePath,
          startLine: firstSpan.startLine,
          endLine: lastSpan.endLine,
          headerEndLine,
          exported,
          exportKind,
          parentId,
          parentName,
          isAnonymous,
          isOverloaded: overloads.length > 1,
          overloadCount: overloads.length,
          normalizedSignature: overloads
            .map((o) => formatFunctionSignature(o, sourceFile))
            .join(" | "),
          normalizedBody: impl.body ? printNode(impl.body, sourceFile) : "",
        });

        if (impl.body && ts.isBlock(impl.body)) {
          visitStatements(impl.body.statements, id, name, depth + 2);
        }
        continue;
      }

      if (ts.isClassDeclaration(stmt)) {
        const name = stmt.name?.text ?? "(default export)";
        const isAnonymous = !stmt.name;
        const span = getLineSpan(stmt, sourceFile);
        const headerEndLine = getHeaderEndLine(
          stmt,
          stmt.members[0],
          sourceFile,
        );
        const { exported, exportKind } = getExportKindFromModifiers(stmt);
        const classId = allocator.allocate(parentId, "class", name);

        symbols.push({
          id: classId,
          name,
          kind: "class",
          filePath,
          startLine: span.startLine,
          endLine: span.endLine,
          headerEndLine,
          exported,
          exportKind,
          parentId,
          parentName,
          isAnonymous,
          isOverloaded: false,
          overloadCount: 1,
          normalizedSignature: formatClassSignature(stmt, sourceFile),
          normalizedBody: formatClassNonMethodBody(stmt, sourceFile),
        });

        visitClassMembers(stmt.members, classId, name, exported, depth + 2);
        continue;
      }

      if (ts.isVariableStatement(stmt)) {
        const { exported, exportKind } = getExportKindFromModifiers(stmt);
        for (const decl of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
          const wrapped = unwrapReactWrapper(decl.initializer);
          if (!wrapped) continue;

          const name = decl.name.text;
          const span = getLineSpan(stmt, sourceFile);
          const headerEndLine = getHeaderEndLine(
            decl,
            wrapped.fn.body,
            sourceFile,
          );
          const kind = classifyFunctionKind(
            name,
            wrapped.fn,
            scriptKind,
            wrapped.isReactWrapper,
          );
          const id = allocator.allocate(parentId, kind, name);

          symbols.push({
            id,
            name,
            kind,
            filePath,
            startLine: span.startLine,
            endLine: span.endLine,
            headerEndLine,
            exported,
            exportKind,
            parentId,
            parentName,
            isAnonymous: false,
            isOverloaded: false,
            overloadCount: 1,
            normalizedSignature: formatFunctionSignature(wrapped.fn, sourceFile),
            normalizedBody: printNode(wrapped.fn.body, sourceFile),
          });

          if (ts.isBlock(wrapped.fn.body)) {
            visitStatements(wrapped.fn.body.statements, id, name, depth + 2);
          }
        }
        continue;
      }

      if (ts.isExportDeclaration(stmt) && parentId === null) {
        if (stmt.moduleSpecifier) {
          const span = getLineSpan(stmt, sourceFile);
          const moduleName = ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : printNode(stmt.moduleSpecifier, sourceFile);
          const name = `reexport:${moduleName}`;
          const id = allocator.allocate(null, "reexport", name);
          symbols.push({
            id,
            name,
            kind: "reexport",
            filePath,
            startLine: span.startLine,
            endLine: span.endLine,
            headerEndLine: span.endLine,
            exported: true,
            exportKind: "reexport",
            parentId: null,
            parentName: null,
            isAnonymous: false,
            isOverloaded: false,
            overloadCount: 1,
            normalizedSignature: printNode(stmt, sourceFile),
            normalizedBody: "",
          });
        } else if (
          stmt.exportClause &&
          ts.isNamedExports(stmt.exportClause)
        ) {
          for (const spec of stmt.exportClause.elements) {
            const localName = (spec.propertyName ?? spec.name).text;
            namedExports.add(localName);
          }
        }
        continue;
      }

      if (ts.isExportAssignment(stmt) && !stmt.isExportEquals && parentId === null) {
        if (ts.isIdentifier(stmt.expression)) {
          defaultExports.add(stmt.expression.text);
        } else {
          const wrapped = unwrapReactWrapper(stmt.expression);
          if (wrapped) {
            const span = getLineSpan(stmt, sourceFile);
            const headerEndLine = getHeaderEndLine(
              wrapped.fn,
              wrapped.fn.body,
              sourceFile,
            );
            const isJsx =
              scriptKind === ts.ScriptKind.TSX ||
              scriptKind === ts.ScriptKind.JSX ||
              containsJsx(wrapped.fn.body);
            const kind: SymbolKind =
              wrapped.isReactWrapper || isJsx ? "component" : "function";
            const name = "(default export)";
            const id = allocator.allocate(null, kind, name);

            symbols.push({
              id,
              name,
              kind,
              filePath,
              startLine: span.startLine,
              endLine: span.endLine,
              headerEndLine,
              exported: true,
              exportKind: "default",
              parentId: null,
              parentName: null,
              isAnonymous: true,
              isOverloaded: false,
              overloadCount: 1,
              normalizedSignature: formatFunctionSignature(
                wrapped.fn,
                sourceFile,
              ),
              normalizedBody: printNode(wrapped.fn.body, sourceFile),
            });

            if (ts.isBlock(wrapped.fn.body)) {
              visitStatements(wrapped.fn.body.statements, id, name, depth + 2);
            }
          }
        }
      }
    }
  };

  const visitClassMembers = (
    members: readonly ts.ClassElement[],
    classId: string,
    className: string,
    classExported: boolean,
    depth: number,
  ) => {
    if (!trackNode(depth)) return;

    for (let i = 0; i < members.length; i += 1) {
      if (truncatedTraversal) return;
      const member = members[i];
      if (!trackNode(depth + 1)) return;

      if (ts.isConstructorDeclaration(member)) {
        const span = getLineSpan(member, sourceFile);
        const headerEndLine = getHeaderEndLine(member, member.body, sourceFile);
        const id = allocator.allocate(classId, "constructor", "constructor");
        symbols.push({
          id,
          name: "constructor",
          kind: "constructor",
          filePath,
          startLine: span.startLine,
          endLine: span.endLine,
          headerEndLine,
          exported: classExported,
          exportKind: classExported ? "named" : "none",
          parentId: classId,
          parentName: className,
          isAnonymous: false,
          isOverloaded: false,
          overloadCount: 1,
          normalizedSignature: formatFunctionSignature(member, sourceFile),
          normalizedBody: member.body ? printNode(member.body, sourceFile) : "",
        });
        if (member.body) {
          visitStatements(member.body.statements, id, "constructor", depth + 2);
        }
        continue;
      }

      if (ts.isMethodDeclaration(member)) {
        const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
          ? member.name.text
          : printNode(member.name, sourceFile);
        const overloads: ts.MethodDeclaration[] = [member];
        if (!member.body) {
          while (i + 1 < members.length) {
            const next = members[i + 1];
            if (
              ts.isMethodDeclaration(next) &&
              printNode(next.name, sourceFile) === printNode(member.name, sourceFile)
            ) {
              overloads.push(next);
              i += 1;
              if (next.body) break;
            } else {
              break;
            }
          }
        }
        const impl = overloads.find((o) => o.body) ?? overloads[overloads.length - 1];
        const firstSpan = getLineSpan(overloads[0], sourceFile);
        const lastSpan = getLineSpan(impl, sourceFile);
        const headerEndLine = getHeaderEndLine(impl, impl.body, sourceFile);
        const id = allocator.allocate(classId, "method", name);

        symbols.push({
          id,
          name,
          kind: "method",
          filePath,
          startLine: firstSpan.startLine,
          endLine: lastSpan.endLine,
          headerEndLine,
          exported: classExported,
          exportKind: classExported ? "named" : "none",
          parentId: classId,
          parentName: className,
          isAnonymous: false,
          isOverloaded: overloads.length > 1,
          overloadCount: overloads.length,
          normalizedSignature: overloads
            .map((o) => formatFunctionSignature(o, sourceFile))
            .join(" | "),
          normalizedBody: impl.body ? printNode(impl.body, sourceFile) : "",
        });

        if (impl.body) {
          visitStatements(impl.body.statements, id, name, depth + 2);
        }
        continue;
      }

      if (
        ts.isPropertyDeclaration(member) &&
        member.initializer &&
        (ts.isArrowFunction(member.initializer) ||
          ts.isFunctionExpression(member.initializer))
      ) {
        const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
          ? member.name.text
          : printNode(member.name, sourceFile);
        const span = getLineSpan(member, sourceFile);
        const headerEndLine = getHeaderEndLine(
          member,
          member.initializer.body,
          sourceFile,
        );
        const id = allocator.allocate(classId, "method", name);

        symbols.push({
          id,
          name,
          kind: "method",
          filePath,
          startLine: span.startLine,
          endLine: span.endLine,
          headerEndLine,
          exported: classExported,
          exportKind: classExported ? "named" : "none",
          parentId: classId,
          parentName: className,
          isAnonymous: false,
          isOverloaded: false,
          overloadCount: 1,
          normalizedSignature: formatFunctionSignature(
            member.initializer,
            sourceFile,
          ),
          normalizedBody: printNode(member.initializer.body, sourceFile),
        });

        if (ts.isBlock(member.initializer.body)) {
          visitStatements(
            member.initializer.body.statements,
            id,
            name,
            depth + 2,
          );
        }
      }
    }
  };

  visitStatements(sourceFile.statements, null, null, 0);

  if (truncatedTraversal) {
    uncertainties.push("ast-traversal-limit-reached");
  }

  for (const symbol of symbols) {
    if (symbol.parentId !== null) continue;
    if (defaultExports.has(symbol.name)) {
      symbol.exported = true;
      symbol.exportKind = "default";
    } else if (namedExports.has(symbol.name) && !symbol.exported) {
      symbol.exported = true;
      symbol.exportKind = "named";
    }
  }

  return {
    supported: true,
    symbols,
    hasSyntaxErrors,
    syntaxErrorCount,
    truncatedTraversal,
    uncertainties,
  };
}
