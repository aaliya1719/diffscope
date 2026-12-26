import { compareFileSymbols } from "@/lib/analysis/symbols/compare";
import {
  extractSymbolsFromSource,
  getScriptKind,
} from "@/lib/analysis/symbols/extract";
import type {
  FileSymbolAnalysis,
  SymbolAnalysisReport,
} from "@/lib/analysis/symbols/types";
import type { SnapshotFileContent } from "@/lib/github/snapshot-types";
import type { ChangedFile, RepositorySnapshotReport } from "@/lib/types";

const SUPPORTED_LANGUAGES = ["TypeScript (.ts)", "TSX (.tsx)", "JavaScript (.js)", "JSX (.jsx)"];

export type AnalyzeSymbolChangesInput = {
  files: ChangedFile[];
  patches: Map<string, string>;
  snapshotFiles: SnapshotFileContent[];
  snapshotReport: RepositorySnapshotReport;
};

export function analyzeSymbolChanges(
  input: AnalyzeSymbolChangesInput,
): SymbolAnalysisReport {
  const { files, patches, snapshotFiles, snapshotReport } = input;
  const uncertainties = new Set<string>();

  if (snapshotReport.status !== "complete") {
    uncertainties.add(`snapshot-${snapshotReport.status}`);
    for (const reason of snapshotReport.reasons) {
      uncertainties.add(reason);
    }
  }

  if (snapshotReport.status === "unavailable" && snapshotFiles.length === 0) {
    return {
      status: "unavailable",
      supportedLanguages: SUPPORTED_LANGUAGES,
      filesAnalyzed: 0,
      filesSkipped: files.length,
      summary: { added: 0, modified: 0, removed: 0, unchanged: 0 },
      files: [],
      uncertainties: [...uncertainties],
    };
  }

  const contentMap = new Map<string, string>();
  for (const file of snapshotFiles) {
    contentMap.set(`${file.version}:${file.path}`, file.content);
  }

  const fileAnalyses: FileSymbolAnalysis[] = [];
  let filesAnalyzed = 0;
  let filesSkipped = 0;
  const summary = { added: 0, modified: 0, removed: 0, unchanged: 0 };

  for (const file of files) {
    const previousPath = file.previousFilename ?? null;
    const headSupported = getScriptKind(file.path) !== null;
    const baseSupported = previousPath ? getScriptKind(previousPath) !== null : headSupported;

    if (!headSupported && !baseSupported) {
      filesSkipped += 1;
      fileAnalyses.push({
        filePath: file.path,
        previousFilePath: previousPath,
        fileStatus: file.status,
        status: "unsupported-language",
        changes: [],
        nearbySymbols: [],
        unchangedCount: 0,
        uncertainties: ["unsupported-language"],
      });
      continue;
    }

    const baseLookupPath = previousPath ?? file.path;
    const baseContent =
      file.status === "added"
        ? undefined
        : contentMap.get(`base:${baseLookupPath}`);
    const headContent =
      file.status === "removed" || file.status === "deleted"
        ? undefined
        : contentMap.get(`head:${file.path}`);

    const baseExtraction =
      baseContent !== undefined
        ? extractSymbolsFromSource(baseLookupPath, baseContent)
        : null;
    const headExtraction =
      headContent !== undefined
        ? extractSymbolsFromSource(file.path, headContent)
        : null;

    const analysis = compareFileSymbols({
      filePath: file.path,
      previousFilePath: previousPath,
      fileStatus: file.status,
      baseExtraction,
      headExtraction,
      patch: patches.get(file.path),
    });

    fileAnalyses.push(analysis);
    if (analysis.status === "analyzed" || analysis.status === "partial") {
      filesAnalyzed += 1;
    } else {
      filesSkipped += 1;
    }

    for (const change of analysis.changes) {
      if (change.status === "added") summary.added += 1;
      else if (change.status === "modified") summary.modified += 1;
      else if (change.status === "removed") summary.removed += 1;
    }
    summary.unchanged += analysis.unchangedCount;

    for (const item of analysis.uncertainties) {
      uncertainties.add(item);
    }
  }

  const hasIncompleteFiles = fileAnalyses.some(
    (file) => file.status === "partial" || file.status === "unavailable",
  );
  const status: SymbolAnalysisReport["status"] =
    snapshotReport.status === "unavailable" && filesAnalyzed === 0
      ? "unavailable"
      : snapshotReport.status === "complete" && !hasIncompleteFiles
        ? "complete"
        : "partial";

  return {
    status,
    supportedLanguages: SUPPORTED_LANGUAGES,
    filesAnalyzed,
    filesSkipped,
    summary,
    files: fileAnalyses,
    uncertainties: [...uncertainties],
  };
}

export * from "@/lib/analysis/symbols/types";
export * from "@/lib/analysis/symbols/extract";
export * from "@/lib/analysis/symbols/compare";
