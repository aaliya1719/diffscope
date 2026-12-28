import { getScriptKind } from "@/lib/analysis/symbols/extract";
import type {
  SymbolAnalysisReport,
  SymbolChange,
} from "@/lib/analysis/symbols/types";
import type { SnapshotFileContent } from "@/lib/github/snapshot-types";
import type { ChangedFile, RepositorySnapshotReport } from "@/lib/types";
import {
  parseModuleInfo,
  type ParsedModuleInfo,
  type SymbolUsageSite,
} from "@/lib/analysis/dependencies/parse-module";
import {
  parseTsConfigFromSnapshot,
  resolveModuleSpecifier,
} from "@/lib/analysis/dependencies/resolve";
import {
  DEFAULT_DEPENDENCY_LIMITS,
  type DependencyEvidence,
  type DependencyImpactReport,
  type DependencyLimits,
  type DependencyRelationshipType,
  type EvidenceClassification,
  type ImpactedSymbolConsumer,
  type ImpactedSymbolReport,
} from "@/lib/analysis/dependencies/types";

export type AnalyzeDependencyImpactInput = {
  files: ChangedFile[];
  snapshotFiles: SnapshotFileContent[];
  snapshotReport: RepositorySnapshotReport;
  symbolChanges?: SymbolAnalysisReport;
  limits?: Partial<DependencyLimits>;
};

type ResolvedExportTarget = {
  filePath: string;
  exportName: string;
  path: string[];
  classification: EvidenceClassification;
  reason?: string;
};

type ChangedExportEntry = {
  change: SymbolChange;
  exportNames: Set<string>;
  isDefault: boolean;
};

function mergeLimits(
  overrides?: Partial<DependencyLimits>,
): DependencyLimits {
  return {
    ...DEFAULT_DEPENDENCY_LIMITS,
    ...(overrides ?? {}),
  };
}

export function analyzeDependencyImpact(
  input: AnalyzeDependencyImpactInput,
): DependencyImpactReport {
  const limits = mergeLimits(input.limits);
  const deadline = Date.now() + limits.maxDurationMs;
  const reasons = new Set<string>();

  if (input.snapshotReport.status !== "complete") {
    reasons.add(`snapshot-${input.snapshotReport.status}`);
    for (const reason of input.snapshotReport.reasons) {
      reasons.add(reason);
    }
  }

  if (
    input.snapshotReport.status === "unavailable" &&
    input.snapshotFiles.length === 0
  ) {
    return {
      status: "unavailable",
      filesAnalyzed: 0,
      filesSkipped: input.files.length,
      graph: { nodeCount: 0, edgeCount: 0, maxDepthReached: 0 },
      summary: {
        impactedFiles: 0,
        impactedSymbols: 0,
        directConsumers: 0,
        inferredConsumers: 0,
        unresolvedReferences: 0,
      },
      impactedFiles: [],
      impactedSymbols: [],
      unresolvedReferences: [],
      limits,
      reasons: [...reasons],
    };
  }

  const headFiles = new Map<string, string>();
  const baseFiles = new Map<string, string>();
  for (const file of input.snapshotFiles) {
    if (file.version === "head") {
      headFiles.set(file.path, file.content);
    } else {
      baseFiles.set(file.path, file.content);
    }
  }

  const renamedPaths = new Map<string, string>();
  const deletedFiles = new Set<string>();
  for (const file of input.files) {
    if (file.status === "renamed" && file.previousFilename) {
      renamedPaths.set(file.previousFilename, file.path);
    }
    if (file.status === "removed" || file.status === "deleted") {
      deletedFiles.add(file.path);
    }
  }

  const tsConfig = parseTsConfigFromSnapshot(headFiles);
  const knownHeadCodeFiles = new Set<string>();
  for (const filePath of headFiles.keys()) {
    if (getScriptKind(filePath) !== null) {
      knownHeadCodeFiles.add(filePath);
    }
  }

  const modules = new Map<string, ParsedModuleInfo>();
  let filesAnalyzed = 0;
  let filesSkipped = 0;
  let nodeCount = 0;
  let edgeCount = 0;
  let maxDepthReached = 0;
  let budgetExhausted = false;

  const checkDuration = (): boolean => {
    if (Date.now() > deadline) {
      reasons.add("duration-budget");
      budgetExhausted = true;
      return false;
    }
    return true;
  };

  for (const [filePath, content] of headFiles.entries()) {
    if (!checkDuration()) break;
    if (getScriptKind(filePath) === null) {
      filesSkipped += 1;
      continue;
    }
    if (filesAnalyzed >= limits.maxFiles) {
      reasons.add("file-budget");
      budgetExhausted = true;
      filesSkipped += 1;
      continue;
    }
    if (nodeCount >= limits.maxNodes) {
      reasons.add("node-budget");
      budgetExhausted = true;
      filesSkipped += 1;
      continue;
    }

    const parsed = parseModuleInfo(filePath, content);
    modules.set(filePath, parsed);
    filesAnalyzed += 1;
    nodeCount += 1 + parsed.symbols.length;
    if (parsed.truncated) reasons.add("ast-traversal-limit-reached");
    if (parsed.hasSyntaxErrors) reasons.add("syntax-errors-detected");
  }

  // Also parse base-only deleted files so we know their export aliases if needed
  const baseModules = new Map<string, ParsedModuleInfo>();
  for (const deletedPath of deletedFiles) {
    if (!checkDuration()) break;
    if (getScriptKind(deletedPath) === null) continue;
    const baseContent = baseFiles.get(deletedPath);
    if (!baseContent) continue;
    baseModules.set(deletedPath, parseModuleInfo(deletedPath, baseContent));
  }

  // Index changed exported symbols by their canonical file path
  const changedExportsByFile = new Map<string, ChangedExportEntry[]>();
  const changedSymbolList: SymbolChange[] = [];
  for (const fileAnalysis of input.symbolChanges?.files ?? []) {
    for (const change of fileAnalysis.changes) {
      if (!change.exported && change.exportKind !== "reexport") continue;
      if (change.status === "unchanged") continue;
      changedSymbolList.push(change);

      const mod =
        modules.get(change.filePath) ?? baseModules.get(change.filePath);
      const exportNames = new Set<string>([change.name]);
      let isDefault = change.exportKind === "default";

      if (mod) {
        const aliases = mod.localExportAliases.get(change.name);
        if (aliases) {
          for (const alias of aliases) exportNames.add(alias);
        }
        if (mod.defaultExportLocalName === change.name) {
          isDefault = true;
        }
      }
      if (isDefault) exportNames.add("default");

      const list = changedExportsByFile.get(change.filePath) ?? [];
      list.push({ change, exportNames, isDefault });
      changedExportsByFile.set(change.filePath, list);
    }
  }

  const resolveExportTarget = (
    startFile: string,
    exportName: string,
    initialPath: string[],
  ): ResolvedExportTarget[] => {
    const results: ResolvedExportTarget[] = [];
    const visiting = new Set<string>();

    const walk = (
      currentFile: string,
      currentExport: string,
      chain: string[],
      depth: number,
    ): void => {
      if (depth > maxDepthReached) maxDepthReached = depth;
      if (depth > limits.maxDepth) {
        reasons.add("depth-budget");
        budgetExhausted = true;
        return;
      }
      if (!checkDuration()) return;

      const visitKey = `${currentFile}:${currentExport}`;
      if (visiting.has(visitKey)) {
        reasons.add("reexport-cycle-detected");
        return;
      }
      visiting.add(visitKey);

      try {
        const mod = modules.get(currentFile);
        if (!mod) {
          // Target might be a deleted file or not in snapshot
          results.push({
            filePath: currentFile,
            exportName: currentExport,
            path: chain,
            classification: "direct",
          });
          return;
        }

        // Check direct local symbols or local export aliases in currentFile
        const changedEntries = changedExportsByFile.get(currentFile) ?? [];
        for (const entry of changedEntries) {
          if (
            entry.exportNames.has(currentExport) ||
            (currentExport === "default" && entry.isDefault)
          ) {
            results.push({
              filePath: currentFile,
              exportName: currentExport,
              path: chain,
              classification: "direct",
            });
          }
        }

        // Check explicit re-exports
        for (const reexp of mod.reexports) {
          const matchesNamed =
            reexp.exportedName !== null && reexp.exportedName === currentExport;
          const matchesWildcard = reexp.exportedName === null;
          if (!matchesNamed && !matchesWildcard) continue;

          if (edgeCount >= limits.maxEdges) {
            reasons.add("edge-budget");
            budgetExhausted = true;
            return;
          }
          edgeCount += 1;

          const targetRes = resolveModuleSpecifier({
            fromFile: currentFile,
            specifier: reexp.specifier,
            knownFiles: knownHeadCodeFiles,
            renamedPaths,
            deletedFiles,
            tsConfig,
          });
          if (targetRes.kind !== "resolved") continue;

          const nextExport =
            reexp.targetName !== null ? reexp.targetName : currentExport;
          walk(
            targetRes.filePath,
            nextExport,
            [...chain, targetRes.filePath],
            depth + 1,
          );
        }
      } finally {
        visiting.delete(visitKey);
      }
    };

    walk(startFile, exportName, initialPath, 1);

    // If multiple wildcard re-export branches resolved, mark as inferred/ambiguous
    if (results.length > 1) {
      return results.map((item) => ({
        ...item,
        classification: "inferred",
        reason: "ambiguous-wildcard-reexport",
      }));
    }
    return results;
  };

  const unresolvedReferences: DependencyEvidence[] = [];
  const consumersBySymbolId = new Map<string, ImpactedSymbolConsumer[]>();
  const impactedFileSet = new Set<string>();
  let totalReferences = 0;

  const addConsumer = (
    symbolId: string,
    consumer: ImpactedSymbolConsumer,
  ): void => {
    if (totalReferences >= limits.maxReferences) {
      reasons.add("reference-budget");
      budgetExhausted = true;
      return;
    }
    totalReferences += 1;
    const list = consumersBySymbolId.get(symbolId) ?? [];
    list.push(consumer);
    consumersBySymbolId.set(symbolId, list);
    impactedFileSet.add(consumer.consumerFile);
  };

  for (const [consumerFile, mod] of modules.entries()) {
    if (!checkDuration() || budgetExhausted) break;

    const usagesByLocal = new Map<string, SymbolUsageSite[]>();
    for (const usage of mod.usages) {
      const list = usagesByLocal.get(usage.localName) ?? [];
      list.push(usage);
      usagesByLocal.set(usage.localName, list);
    }

    for (const imp of mod.imports) {
      if (budgetExhausted || !checkDuration()) break;
      if (edgeCount >= limits.maxEdges) {
        reasons.add("edge-budget");
        budgetExhausted = true;
        break;
      }

      const resolution = resolveModuleSpecifier({
        fromFile: consumerFile,
        specifier: imp.specifier,
        knownFiles: knownHeadCodeFiles,
        renamedPaths,
        deletedFiles,
        tsConfig,
      });

      if (resolution.kind === "external") continue;

      if (resolution.kind === "unresolved") {
        unresolvedReferences.push({
          sourceFile: consumerFile,
          line: imp.line,
          column: imp.column,
          relationship: imp.relationship,
          classification: "unresolved",
          specifier: imp.specifier,
          importedName: imp.importedName,
          localName: imp.localName,
          reason: resolution.reason,
        });
        continue;
      }

      if (resolution.kind === "ambiguous") {
        unresolvedReferences.push({
          sourceFile: consumerFile,
          line: imp.line,
          column: imp.column,
          relationship: imp.relationship,
          classification: "unresolved",
          specifier: imp.specifier,
          importedName: imp.importedName,
          localName: imp.localName,
          reason: resolution.reason,
        });
        continue;
      }

      edgeCount += 1;

      if (imp.relationship === "side-effect-import") {
        continue;
      }

      const localUsages = imp.localName
        ? usagesByLocal.get(imp.localName) ?? []
        : [];

      // Namespace import: import * as ns from "./mod"
      if (imp.importedName === "*") {
        const changedInTarget =
          changedExportsByFile.get(resolution.filePath) ?? [];
        for (const usage of localUsages) {
          if (usage.memberName) {
            const targets = resolveExportTarget(
              resolution.filePath,
              usage.memberName,
              [consumerFile, resolution.filePath],
            );
            for (const target of targets) {
              const entries = changedExportsByFile.get(target.filePath) ?? [];
              for (const entry of entries) {
                if (!entry.exportNames.has(target.exportName)) continue;
                const classification: EvidenceClassification =
                  resolution.staleRename || target.classification === "inferred"
                    ? "inferred"
                    : "direct";
                addConsumer(entry.change.id, {
                  consumerFile,
                  consumerSymbolId: usage.enclosingSymbolId,
                  consumerSymbolName: usage.enclosingSymbolName,
                  classification,
                  relationship: imp.relationship,
                  dependencyPath: target.path,
                  depth: target.path.length - 1,
                  line: usage.line,
                  column: usage.column,
                  ...(resolution.staleRename
                    ? { reason: "stale-import-after-rename" }
                    : target.reason
                      ? { reason: target.reason }
                      : {}),
                });
              }
            }
          } else if (usage.isDynamicMemberAccess) {
            for (const entry of changedInTarget) {
              addConsumer(entry.change.id, {
                consumerFile,
                consumerSymbolId: usage.enclosingSymbolId,
                consumerSymbolName: usage.enclosingSymbolName,
                classification: "inferred",
                relationship: imp.relationship,
                dependencyPath: [consumerFile, resolution.filePath],
                depth: 1,
                line: usage.line,
                column: usage.column,
                reason: "namespace-dynamic-access",
              });
            }
          }
        }
        continue;
      }

      if (!imp.importedName) continue;

      const targets = resolveExportTarget(
        resolution.filePath,
        imp.importedName,
        [consumerFile, resolution.filePath],
      );

      for (const target of targets) {
        const entries = changedExportsByFile.get(target.filePath) ?? [];
        for (const entry of entries) {
          const nameMatches =
            entry.exportNames.has(target.exportName) ||
            (target.exportName === "default" && entry.isDefault);
          if (!nameMatches) continue;

          const classification: EvidenceClassification =
            resolution.staleRename || target.classification === "inferred"
              ? "inferred"
              : "direct";
          const reason = resolution.staleRename
            ? "stale-import-after-rename"
            : target.reason;

          if (localUsages.length > 0) {
            for (const usage of localUsages) {
              addConsumer(entry.change.id, {
                consumerFile,
                consumerSymbolId: usage.enclosingSymbolId,
                consumerSymbolName: usage.enclosingSymbolName,
                classification,
                relationship: imp.relationship,
                dependencyPath: target.path,
                depth: target.path.length - 1,
                line: usage.line,
                column: usage.column,
                ...(reason ? { reason } : {}),
              });
            }
          } else {
            addConsumer(entry.change.id, {
              consumerFile,
              consumerSymbolId: null,
              consumerSymbolName: null,
              classification,
              relationship: imp.relationship,
              dependencyPath: target.path,
              depth: target.path.length - 1,
              line: imp.line,
              column: imp.column,
              ...(reason ? { reason } : {}),
            });
          }
        }
      }
    }

    // Dynamic imports
    for (const dyn of mod.dynamicImports) {
      if (budgetExhausted || !checkDuration()) break;
      if (!dyn.specifier) {
        unresolvedReferences.push({
          sourceFile: consumerFile,
          line: dyn.line,
          column: dyn.column,
          relationship: "dynamic-import",
          classification: "unresolved",
          specifier: "<dynamic>",
          importedName: null,
          localName: null,
          reason: "dynamic-non-literal-import",
        });
        continue;
      }

      const resolution = resolveModuleSpecifier({
        fromFile: consumerFile,
        specifier: dyn.specifier,
        knownFiles: knownHeadCodeFiles,
        renamedPaths,
        deletedFiles,
        tsConfig,
      });

      if (resolution.kind === "external") continue;
      if (resolution.kind !== "resolved") {
        unresolvedReferences.push({
          sourceFile: consumerFile,
          line: dyn.line,
          column: dyn.column,
          relationship: "dynamic-import",
          classification: "unresolved",
          specifier: dyn.specifier,
          importedName: null,
          localName: null,
          reason: resolution.reason,
        });
        continue;
      }

      const entries = changedExportsByFile.get(resolution.filePath) ?? [];
      for (const entry of entries) {
        const relationship: DependencyRelationshipType = "dynamic-import";
        addConsumer(entry.change.id, {
          consumerFile,
          consumerSymbolId: null,
          consumerSymbolName: null,
          classification: "inferred",
          relationship,
          dependencyPath: [consumerFile, resolution.filePath],
          depth: 1,
          line: dyn.line,
          column: dyn.column,
          reason: "dynamic-import-module-level",
        });
      }
    }
  }

  const impactedSymbols: ImpactedSymbolReport[] = [];
  let directConsumers = 0;
  let inferredConsumers = 0;

  for (const change of changedSymbolList) {
    const consumers = consumersBySymbolId.get(change.id) ?? [];
    for (const consumer of consumers) {
      if (consumer.classification === "direct") directConsumers += 1;
      else if (consumer.classification === "inferred") inferredConsumers += 1;
    }
    impactedSymbols.push({
      symbolId: change.id,
      symbolName: change.name,
      symbolKind: change.kind,
      changeStatus: change.status,
      filePath: change.filePath,
      previousFilePath: change.previousFilePath,
      exported: change.exported,
      consumers,
    });
  }

  const impactedFiles = [...impactedFileSet].sort();
  const isComplete =
    input.snapshotReport.status === "complete" &&
    !budgetExhausted &&
    unresolvedReferences.length === 0 &&
    !reasons.has("syntax-errors-detected") &&
    !reasons.has("ast-traversal-limit-reached");

  return {
    status: isComplete ? "complete" : "partial",
    filesAnalyzed,
    filesSkipped,
    graph: {
      nodeCount,
      edgeCount,
      maxDepthReached,
    },
    summary: {
      impactedFiles: impactedFiles.length,
      impactedSymbols: impactedSymbols.filter((s) => s.consumers.length > 0)
        .length,
      directConsumers,
      inferredConsumers,
      unresolvedReferences: unresolvedReferences.length,
    },
    impactedFiles,
    impactedSymbols,
    unresolvedReferences,
    limits,
    reasons: [...reasons],
  };
}

export * from "@/lib/analysis/dependencies/types";
export * from "@/lib/analysis/dependencies/resolve";
export * from "@/lib/analysis/dependencies/parse-module";
