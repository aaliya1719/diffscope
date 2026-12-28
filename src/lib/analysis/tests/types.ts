export type TestEvidenceStrength = "direct" | "inferred" | "weak";

export type TestDiscoveryStatus = "complete" | "partial" | "unavailable";

export type TestEvidenceKind =
  | "direct-import"
  | "symbol-reference"
  | "transitive-impact"
  | "changed-test-file"
  | "naming-convention"
  | "directory-proximity";

export type TestEvidenceItem = {
  kind: TestEvidenceKind;
  targetFile: string;
  targetSymbol?: string | null;
  sourceFile: string;
  line?: number | null;
  detail: string;
};

export type DiscoveredTestCandidate = {
  testFile: string;
  strength: TestEvidenceStrength;
  score: number;
  inSnapshot: boolean;
  changedInPr: boolean;
  relatedProductionFiles: string[];
  relatedSymbols: string[];
  evidence: TestEvidenceItem[];
  limitations: string[];
};

export type TestDiscoveryReport = {
  status: TestDiscoveryStatus;
  totalRepositoryTestFiles: number;
  snapshotTestFilesAnalyzed: number;
  candidates: DiscoveredTestCandidate[];
  missingFromSnapshot: string[];
  limitations: string[];
};
