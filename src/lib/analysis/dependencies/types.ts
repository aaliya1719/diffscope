import type { SymbolChangeStatus, SymbolKind } from "@/lib/analysis/symbols/types";

export type EvidenceClassification = "direct" | "inferred" | "unresolved";

export type DependencyRelationshipType =
  | "named-import"
  | "default-import"
  | "namespace-import"
  | "side-effect-import"
  | "reexport"
  | "type-import"
  | "dynamic-import";

export type DependencyLimits = {
  maxFiles: number;
  maxNodes: number;
  maxEdges: number;
  maxDepth: number;
  maxReferences: number;
  maxDurationMs: number;
};

export const DEFAULT_DEPENDENCY_LIMITS: Readonly<DependencyLimits> = {
  maxFiles: 200,
  maxNodes: 1_000,
  maxEdges: 5_000,
  maxDepth: 10,
  maxReferences: 2_000,
  maxDurationMs: 5_000,
};

export type DependencyEvidence = {
  sourceFile: string;
  line: number;
  column: number;
  relationship: DependencyRelationshipType;
  classification: EvidenceClassification;
  specifier: string;
  importedName: string | null;
  localName: string | null;
  reason?: string;
};

export type ImpactedSymbolConsumer = {
  consumerFile: string;
  consumerSymbolId: string | null;
  consumerSymbolName: string | null;
  classification: EvidenceClassification;
  relationship: DependencyRelationshipType;
  dependencyPath: string[];
  depth: number;
  line: number;
  column: number;
  reason?: string;
};

export type ImpactedSymbolReport = {
  symbolId: string;
  symbolName: string;
  symbolKind: SymbolKind;
  changeStatus: SymbolChangeStatus;
  filePath: string;
  previousFilePath: string | null;
  exported: boolean;
  consumers: ImpactedSymbolConsumer[];
};

export type DependencyImpactReport = {
  status: "complete" | "partial" | "unavailable";
  filesAnalyzed: number;
  filesSkipped: number;
  graph: {
    nodeCount: number;
    edgeCount: number;
    maxDepthReached: number;
  };
  summary: {
    impactedFiles: number;
    impactedSymbols: number;
    directConsumers: number;
    inferredConsumers: number;
    unresolvedReferences: number;
  };
  impactedFiles: string[];
  impactedSymbols: ImpactedSymbolReport[];
  unresolvedReferences: DependencyEvidence[];
  limits: DependencyLimits;
  reasons: string[];
};
