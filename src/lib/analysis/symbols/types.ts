export type SymbolKind =
  | "function"
  | "component"
  | "class"
  | "method"
  | "constructor"
  | "reexport";

export type SymbolExportKind = "named" | "default" | "reexport" | "none";

export type SymbolChangeStatus =
  | "added"
  | "modified"
  | "removed"
  | "unchanged";

export type DiffMappingKind =
  | "direct"
  | "body"
  | "nearby"
  | "none";

export type ExtractedSymbol = {
  id: string;
  name: string;
  kind: SymbolKind;
  filePath: string;
  startLine: number;
  endLine: number;
  headerEndLine: number;
  exported: boolean;
  exportKind: SymbolExportKind;
  parentId: string | null;
  parentName: string | null;
  isAnonymous: boolean;
  isOverloaded: boolean;
  overloadCount: number;
  normalizedSignature: string;
  normalizedBody: string;
};

export type ExtractionResult = {
  supported: boolean;
  symbols: ExtractedSymbol[];
  hasSyntaxErrors: boolean;
  syntaxErrorCount: number;
  truncatedTraversal: boolean;
  uncertainties: string[];
};

export type SymbolChange = {
  id: string;
  name: string;
  kind: SymbolKind;
  status: SymbolChangeStatus;
  filePath: string;
  previousFilePath: string | null;
  baseStartLine: number | null;
  baseEndLine: number | null;
  headStartLine: number | null;
  headEndLine: number | null;
  exported: boolean;
  exportKind: SymbolExportKind;
  parentId: string | null;
  parentName: string | null;
  diffMapping: DiffMappingKind;
  changedLines: number[];
  nearbyLines: number[];
};

export type FileSymbolAnalysisStatus =
  | "analyzed"
  | "partial"
  | "unsupported-language"
  | "unavailable";

export type FileSymbolAnalysis = {
  filePath: string;
  previousFilePath: string | null;
  fileStatus: string;
  status: FileSymbolAnalysisStatus;
  changes: SymbolChange[];
  nearbySymbols: SymbolChange[];
  unchangedCount: number;
  uncertainties: string[];
};

export type SymbolAnalysisReport = {
  status: "complete" | "partial" | "unavailable";
  supportedLanguages: string[];
  filesAnalyzed: number;
  filesSkipped: number;
  summary: {
    added: number;
    modified: number;
    removed: number;
    unchanged: number;
  };
  files: FileSymbolAnalysis[];
  uncertainties: string[];
};
