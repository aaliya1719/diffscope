import {
  parseModuleInfo,
  parseTsConfigFromSnapshot,
  resolveModuleSpecifier,
} from "@/lib/analysis/dependencies";
import type { DependencyImpactReport } from "@/lib/analysis/dependencies/types";
import type { SymbolAnalysisReport } from "@/lib/analysis/symbols/types";
import type { SnapshotFileContent } from "@/lib/github/snapshot-types";
import type { ChangedFile, RepositorySnapshotReport } from "@/lib/types";
import {
  hasConventionMatch,
  isProductionSourceFile,
  isTestFilePath,
} from "@/lib/analysis/tests/patterns";
import type {
  DiscoveredTestCandidate,
  TestDiscoveryReport,
  TestEvidenceItem,
  TestEvidenceStrength,
} from "@/lib/analysis/tests/types";

export type DiscoverRelevantTestsInput = {
  files: ChangedFile[];
  snapshotFiles: SnapshotFileContent[];
  snapshotReport: RepositorySnapshotReport;
  symbolChanges?: SymbolAnalysisReport;
  dependencyImpact?: DependencyImpactReport;
  headTreePaths?: string[];
};

const STRENGTH_RANK: Record<TestEvidenceStrength, number> = {
  direct: 3,
  inferred: 2,
  weak: 1,
};

const MAX_DISCOVERED_CANDIDATES = 50;

export function discoverRelevantTests(
  input: DiscoverRelevantTestsInput,
): TestDiscoveryReport {
  const limitations = new Set<string>();
  if (input.snapshotReport.status !== "complete") {
    limitations.add(`snapshot-${input.snapshotReport.status}`);
    for (const reason of input.snapshotReport.reasons) {
      limitations.add(reason);
    }
  }

  const changedTestFiles = new Set<string>();
  const changedProductionFiles = new Set<string>();
  const renamedPaths = new Map<string, string>();
  const deletedFiles = new Set<string>();

  for (const file of input.files) {
    if (isTestFilePath(file.path)) {
      changedTestFiles.add(file.path);
    } else if (isProductionSourceFile(file.path)) {
      changedProductionFiles.add(file.path);
    }
    if (file.status === "renamed" && file.previousFilename) {
      renamedPaths.set(file.previousFilename, file.path);
    }
    if (file.status === "removed" || file.status === "deleted") {
      deletedFiles.add(file.path);
    }
  }

  const impactedProductionFiles = new Set<string>(changedProductionFiles);
  for (const impactedFile of input.dependencyImpact?.impactedFiles ?? []) {
    if (isProductionSourceFile(impactedFile)) {
      impactedProductionFiles.add(impactedFile);
    }
  }

  const headFiles = new Map<string, string>();
  for (const file of input.snapshotFiles) {
    if (file.version === "head") {
      headFiles.set(file.path, file.content);
    }
  }

  const knownTestFiles = new Set<string>();
  for (const p of input.headTreePaths ?? []) {
    if (isTestFilePath(p)) knownTestFiles.add(p);
  }
  for (const p of headFiles.keys()) {
    if (isTestFilePath(p)) knownTestFiles.add(p);
  }
  for (const p of changedTestFiles) {
    knownTestFiles.add(p);
  }

  if (
    input.snapshotReport.status === "unavailable" &&
    knownTestFiles.size === 0 &&
    changedProductionFiles.size === 0
  ) {
    return {
      status: "unavailable",
      totalRepositoryTestFiles: 0,
      snapshotTestFilesAnalyzed: 0,
      candidates: [],
      missingFromSnapshot: [],
      limitations: [...limitations],
    };
  }

  if (
    input.snapshotReport.headTreeStatus !== "complete" &&
    !input.headTreePaths?.length
  ) {
    limitations.add("repository-tree-unavailable-for-test-discovery");
  }

  const tsConfig = parseTsConfigFromSnapshot(headFiles);
  const knownHeadFiles = new Set<string>([
    ...headFiles.keys(),
    ...(input.headTreePaths ?? []),
  ]);

  type CandidateAcc = {
    testFile: string;
    inSnapshot: boolean;
    changedInPr: boolean;
    strength: TestEvidenceStrength;
    score: number;
    relatedProductionFiles: Set<string>;
    relatedSymbols: Set<string>;
    evidence: TestEvidenceItem[];
    limitations: Set<string>;
  };

  const candidates = new Map<string, CandidateAcc>();
  const ensureCandidate = (testFile: string): CandidateAcc => {
    let acc = candidates.get(testFile);
    if (!acc) {
      acc = {
        testFile,
        inSnapshot: headFiles.has(testFile),
        changedInPr: changedTestFiles.has(testFile),
        strength: "weak",
        score: 0,
        relatedProductionFiles: new Set(),
        relatedSymbols: new Set(),
        evidence: [],
        limitations: new Set(),
      };
      candidates.set(testFile, acc);
    }
    return acc;
  };

  const promoteStrength = (
    acc: CandidateAcc,
    next: TestEvidenceStrength,
  ): void => {
    if (STRENGTH_RANK[next] > STRENGTH_RANK[acc.strength]) {
      acc.strength = next;
    }
  };

  // 1. Reuse Phase 3 dependencyImpact symbol consumers that are test files
  for (const impactedSymbol of input.dependencyImpact?.impactedSymbols ?? []) {
    for (const consumer of impactedSymbol.consumers) {
      if (!isTestFilePath(consumer.consumerFile)) continue;
      const acc = ensureCandidate(consumer.consumerFile);
      const isDirect = consumer.classification === "direct";
      promoteStrength(acc, isDirect ? "direct" : "inferred");
      acc.score += isDirect ? 10 : 5;
      acc.relatedProductionFiles.add(impactedSymbol.filePath);
      acc.relatedSymbols.add(impactedSymbol.symbolName);
      acc.evidence.push({
        kind: "symbol-reference",
        targetFile: impactedSymbol.filePath,
        targetSymbol: impactedSymbol.symbolName,
        sourceFile: consumer.consumerFile,
        line: consumer.line,
        detail: `${consumer.classification} ${consumer.relationship} of ${impactedSymbol.symbolName}`,
      });
    }
  }

  // 2. Inspect test files whose head content is in the snapshot
  let snapshotTestFilesAnalyzed = 0;
  for (const testFile of knownTestFiles) {
    const content = headFiles.get(testFile);
    if (content === undefined) continue;
    snapshotTestFilesAnalyzed += 1;

    const parsed = parseModuleInfo(testFile, content);
    if (!parsed.supported) continue;

    for (const imp of parsed.imports) {
      const resolution = resolveModuleSpecifier({
        fromFile: testFile,
        specifier: imp.specifier,
        knownFiles: knownHeadFiles,
        renamedPaths,
        deletedFiles,
        tsConfig,
      });

      if (resolution.kind !== "resolved") continue;

      if (changedProductionFiles.has(resolution.filePath)) {
        const acc = ensureCandidate(testFile);
        const isDirect = !resolution.staleRename;
        promoteStrength(acc, isDirect ? "direct" : "inferred");
        acc.score += isDirect ? 8 : 4;
        acc.relatedProductionFiles.add(resolution.filePath);
        if (imp.importedName && imp.importedName !== "*") {
          acc.relatedSymbols.add(imp.importedName);
        }
        acc.evidence.push({
          kind: "direct-import",
          targetFile: resolution.filePath,
          targetSymbol: imp.importedName,
          sourceFile: testFile,
          line: imp.line,
          detail: resolution.staleRename
            ? `Imports renamed module via previous path (${imp.specifier})`
            : `Directly imports changed module (${imp.specifier})`,
        });
      } else if (impactedProductionFiles.has(resolution.filePath)) {
        const acc = ensureCandidate(testFile);
        promoteStrength(acc, "inferred");
        acc.score += 4;
        acc.relatedProductionFiles.add(resolution.filePath);
        acc.evidence.push({
          kind: "transitive-impact",
          targetFile: resolution.filePath,
          targetSymbol: imp.importedName,
          sourceFile: testFile,
          line: imp.line,
          detail: `Imports impacted module (${imp.specifier})`,
        });
      }
    }
  }

  // 3. Test files modified/added in the PR itself
  for (const testFile of changedTestFiles) {
    const acc = ensureCandidate(testFile);
    promoteStrength(acc, "inferred");
    acc.score += 3;
    acc.evidence.push({
      kind: "changed-test-file",
      targetFile: testFile,
      sourceFile: testFile,
      detail: "Test file was added or modified in this pull request",
    });
  }

  // 4. Naming-convention and directory-proximity matching for tests not yet strongly linked
  //    (especially tests present in headTreePaths or PR files but excluded from snapshotFiles)
  const missingFromSnapshot = new Set<string>();
  for (const testFile of knownTestFiles) {
    if (!headFiles.has(testFile)) {
      missingFromSnapshot.add(testFile);
    }

    for (const prodFile of impactedProductionFiles) {
      const match = hasConventionMatch(testFile, prodFile);
      if (!match.matched || !match.kind) continue;

      const acc = ensureCandidate(testFile);
      acc.relatedProductionFiles.add(prodFile);
      const alreadyHasStaticLinkForFile = acc.evidence.some(
        (e) =>
          (e.kind === "direct-import" ||
            e.kind === "symbol-reference" ||
            e.kind === "transitive-impact") &&
          e.targetFile === prodFile,
      );
      if (!alreadyHasStaticLinkForFile) {
        acc.score += match.kind === "naming-convention" ? 2 : 1;
        acc.evidence.push({
          kind: match.kind,
          targetFile: prodFile,
          sourceFile: testFile,
          detail:
            match.kind === "naming-convention"
              ? `Filename matches ${prodFile} in the same directory; static imports not verified`
              : `Filename stem matches ${prodFile} across directories; static imports not verified`,
        });
      }
    }
  }

  for (const acc of candidates.values()) {
    if (!acc.inSnapshot) {
      acc.limitations.add("test-file-not-in-snapshot");
    }
  }

  if (missingFromSnapshot.size > 0) {
    limitations.add("some-test-files-excluded-from-snapshot");
  }

  const sortedCandidates: DiscoveredTestCandidate[] = [...candidates.values()]
    .sort((a, b) => {
      const rankDiff = STRENGTH_RANK[b.strength] - STRENGTH_RANK[a.strength];
      if (rankDiff !== 0) return rankDiff;
      if (b.score !== a.score) return b.score - a.score;
      return a.testFile.localeCompare(b.testFile);
    })
    .slice(0, MAX_DISCOVERED_CANDIDATES)
    .map((acc) => ({
      testFile: acc.testFile,
      strength: acc.strength,
      score: acc.score,
      inSnapshot: acc.inSnapshot,
      changedInPr: acc.changedInPr,
      relatedProductionFiles: [...acc.relatedProductionFiles].sort(),
      relatedSymbols: [...acc.relatedSymbols].sort(),
      evidence: acc.evidence,
      limitations: [...acc.limitations],
    }));

  const isComplete =
    input.snapshotReport.status === "complete" &&
    input.snapshotReport.headTreeStatus === "complete" &&
    missingFromSnapshot.size === 0;

  return {
    status: isComplete ? "complete" : "partial",
    totalRepositoryTestFiles: knownTestFiles.size,
    snapshotTestFilesAnalyzed,
    candidates: sortedCandidates,
    missingFromSnapshot: [...missingFromSnapshot].sort(),
    limitations: [...limitations],
  };
}

export * from "@/lib/analysis/tests/types";
export * from "@/lib/analysis/tests/patterns";
