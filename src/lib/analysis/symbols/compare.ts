import { parsePatchLines } from "@/lib/analysis/parse-patch";
import type {
  DiffMappingKind,
  ExtractedSymbol,
  ExtractionResult,
  FileSymbolAnalysis,
  SymbolChange,
} from "@/lib/analysis/symbols/types";

const NEARBY_LINE_RADIUS = 3;

function linesInRange(lines: number[], start: number, end: number): number[] {
  return lines.filter((line) => line >= start && line <= end);
}

function nearbyLinesForRange(
  lines: number[],
  start: number,
  end: number,
): number[] {
  return lines.filter(
    (line) =>
      (line >= start - NEARBY_LINE_RADIUS && line < start) ||
      (line > end && line <= end + NEARBY_LINE_RADIUS),
  );
}

function symbolsEqual(base: ExtractedSymbol, head: ExtractedSymbol): boolean {
  return (
    base.kind === head.kind &&
    base.exported === head.exported &&
    base.exportKind === head.exportKind &&
    base.normalizedSignature === head.normalizedSignature &&
    base.normalizedBody === head.normalizedBody
  );
}

function classifyModifiedDiffMapping(
  base: ExtractedSymbol,
  head: ExtractedSymbol,
  addedLines: number[],
  deletedLines: number[],
): { diffMapping: DiffMappingKind; changedLines: number[]; nearbyLines: number[] } {
  const headAdded = linesInRange(addedLines, head.startLine, head.endLine);
  const baseDeleted = linesInRange(deletedLines, base.startLine, base.endLine);
  const changedLines = [...new Set([...headAdded, ...baseDeleted])].sort(
    (a, b) => a - b,
  );
  const nearbyLines = nearbyLinesForRange(addedLines, head.startLine, head.endLine);

  if (
    base.normalizedSignature !== head.normalizedSignature ||
    base.exported !== head.exported ||
    base.exportKind !== head.exportKind
  ) {
    return { diffMapping: "direct", changedLines, nearbyLines };
  }

  const headHeaderHits = linesInRange(
    addedLines,
    head.startLine,
    head.headerEndLine,
  );
  const baseHeaderHits = linesInRange(
    deletedLines,
    base.startLine,
    base.headerEndLine,
  );
  if (headHeaderHits.length > 0 || baseHeaderHits.length > 0) {
    return { diffMapping: "direct", changedLines, nearbyLines };
  }

  if (changedLines.length > 0) {
    return { diffMapping: "body", changedLines, nearbyLines };
  }

  return {
    diffMapping: nearbyLines.length > 0 ? "nearby" : "body",
    changedLines,
    nearbyLines,
  };
}

export function compareFileSymbols(params: {
  filePath: string;
  previousFilePath: string | null;
  fileStatus: string;
  baseExtraction: ExtractionResult | null;
  headExtraction: ExtractionResult | null;
  patch?: string;
}): FileSymbolAnalysis {
  const {
    filePath,
    previousFilePath,
    fileStatus,
    baseExtraction,
    headExtraction,
    patch,
  } = params;

  const uncertainties = new Set<string>();
  const isAddedFile = fileStatus === "added";
  const isDeletedFile = fileStatus === "removed" || fileStatus === "deleted";

  if (
    (baseExtraction && !baseExtraction.supported) ||
    (headExtraction && !headExtraction.supported)
  ) {
    return {
      filePath,
      previousFilePath,
      fileStatus,
      status: "unsupported-language",
      changes: [],
      nearbySymbols: [],
      unchangedCount: 0,
      uncertainties: ["unsupported-language"],
    };
  }

  if (isAddedFile && !headExtraction) {
    return {
      filePath,
      previousFilePath,
      fileStatus,
      status: "unavailable",
      changes: [],
      nearbySymbols: [],
      unchangedCount: 0,
      uncertainties: ["missing-head-source"],
    };
  }

  if (isDeletedFile && !baseExtraction) {
    return {
      filePath,
      previousFilePath,
      fileStatus,
      status: "unavailable",
      changes: [],
      nearbySymbols: [],
      unchangedCount: 0,
      uncertainties: ["missing-base-source"],
    };
  }

  if (!isAddedFile && !baseExtraction) {
    uncertainties.add("missing-base-source");
  }
  if (!isDeletedFile && !headExtraction) {
    uncertainties.add("missing-head-source");
  }

  if (!baseExtraction && !headExtraction) {
    return {
      filePath,
      previousFilePath,
      fileStatus,
      status: "unavailable",
      changes: [],
      nearbySymbols: [],
      unchangedCount: 0,
      uncertainties: [...uncertainties],
    };
  }

  for (const item of baseExtraction?.uncertainties ?? []) {
    uncertainties.add(`base:${item}`);
  }
  for (const item of headExtraction?.uncertainties ?? []) {
    uncertainties.add(`head:${item}`);
  }

  const parsedPatch = parsePatchLines(patch);
  const addedLines = parsedPatch
    .filter((line) => line.kind === "added")
    .map((line) => line.line);
  const deletedLines = parsedPatch
    .filter((line) => line.kind === "deleted")
    .map((line) => line.line);

  const baseSymbols = baseExtraction?.symbols ?? [];
  const headSymbols = headExtraction?.symbols ?? [];
  const baseById = new Map(baseSymbols.map((symbol) => [symbol.id, symbol]));
  const headById = new Map(headSymbols.map((symbol) => [symbol.id, symbol]));

  const changes: SymbolChange[] = [];
  const nearbySymbols: SymbolChange[] = [];
  let unchangedCount = 0;

  // If one side is missing on a modified/renamed file, report extracted side with uncertainty
  if (!isAddedFile && !isDeletedFile && (!baseExtraction || !headExtraction)) {
    const available = headSymbols.length > 0 ? headSymbols : baseSymbols;
    for (const symbol of available) {
      const relevantLines = headExtraction
        ? linesInRange(addedLines, symbol.startLine, symbol.endLine)
        : linesInRange(deletedLines, symbol.startLine, symbol.endLine);
      if (relevantLines.length > 0) {
        changes.push({
          id: symbol.id,
          name: symbol.name,
          kind: symbol.kind,
          status: "modified",
          filePath,
          previousFilePath,
          baseStartLine: baseExtraction ? symbol.startLine : null,
          baseEndLine: baseExtraction ? symbol.endLine : null,
          headStartLine: headExtraction ? symbol.startLine : null,
          headEndLine: headExtraction ? symbol.endLine : null,
          exported: symbol.exported,
          exportKind: symbol.exportKind,
          parentId: symbol.parentId,
          parentName: symbol.parentName,
          diffMapping: "body",
          changedLines: relevantLines,
          nearbyLines: [],
        });
      } else {
        unchangedCount += 1;
      }
    }

    return {
      filePath,
      previousFilePath,
      fileStatus,
      status: "partial",
      changes,
      nearbySymbols,
      unchangedCount,
      uncertainties: [...uncertainties],
    };
  }

  for (const head of headSymbols) {
    const base = baseById.get(head.id);
    if (!base) {
      const changedLines = linesInRange(addedLines, head.startLine, head.endLine);
      changes.push({
        id: head.id,
        name: head.name,
        kind: head.kind,
        status: "added",
        filePath,
        previousFilePath,
        baseStartLine: null,
        baseEndLine: null,
        headStartLine: head.startLine,
        headEndLine: head.endLine,
        exported: head.exported,
        exportKind: head.exportKind,
        parentId: head.parentId,
        parentName: head.parentName,
        diffMapping: "direct",
        changedLines,
        nearbyLines: [],
      });
      continue;
    }

    if (symbolsEqual(base, head)) {
      unchangedCount += 1;
      const nearby = nearbyLinesForRange(addedLines, head.startLine, head.endLine);
      if (nearby.length > 0) {
        nearbySymbols.push({
          id: head.id,
          name: head.name,
          kind: head.kind,
          status: "unchanged",
          filePath,
          previousFilePath,
          baseStartLine: base.startLine,
          baseEndLine: base.endLine,
          headStartLine: head.startLine,
          headEndLine: head.endLine,
          exported: head.exported,
          exportKind: head.exportKind,
          parentId: head.parentId,
          parentName: head.parentName,
          diffMapping: "nearby",
          changedLines: [],
          nearbyLines: nearby,
        });
      }
      continue;
    }

    const mapping = classifyModifiedDiffMapping(
      base,
      head,
      addedLines,
      deletedLines,
    );
    changes.push({
      id: head.id,
      name: head.name,
      kind: head.kind,
      status: "modified",
      filePath,
      previousFilePath,
      baseStartLine: base.startLine,
      baseEndLine: base.endLine,
      headStartLine: head.startLine,
      headEndLine: head.endLine,
      exported: head.exported,
      exportKind: head.exportKind,
      parentId: head.parentId,
      parentName: head.parentName,
      diffMapping: mapping.diffMapping,
      changedLines: mapping.changedLines,
      nearbyLines: mapping.nearbyLines,
    });
  }

  for (const base of baseSymbols) {
    if (headById.has(base.id)) continue;
    const changedLines = linesInRange(deletedLines, base.startLine, base.endLine);
    changes.push({
      id: base.id,
      name: base.name,
      kind: base.kind,
      status: "removed",
      filePath,
      previousFilePath,
      baseStartLine: base.startLine,
      baseEndLine: base.endLine,
      headStartLine: null,
      headEndLine: null,
      exported: base.exported,
      exportKind: base.exportKind,
      parentId: base.parentId,
      parentName: base.parentName,
      diffMapping: "direct",
      changedLines,
      nearbyLines: [],
    });
  }

  return {
    filePath,
    previousFilePath,
    fileStatus,
    status: uncertainties.size > 0 ? "partial" : "analyzed",
    changes,
    nearbySymbols,
    unchangedCount,
    uncertainties: [...uncertainties],
  };
}
