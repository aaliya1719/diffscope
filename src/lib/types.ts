import type { DependencyImpactReport } from "@/lib/analysis/dependencies/types";
import type { SymbolAnalysisReport } from "@/lib/analysis/symbols/types";
import type { TestDiscoveryReport } from "@/lib/analysis/tests/types";

export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Confidence = "observed" | "potential";

export type PullRequestInput = {
  owner: string;
  repo: string;
  number: number;
  url: string;
};

export type PullRequestMetadata = {
  url: string;
  number: number;
  repository: string;
  title: string;
  body: string | null;
  author: string;
  authorAvatar: string | null;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  baseBranch: string;
  headBranch: string;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commitCount: number;
};

export type ChangedFile = {
  path: string;
  previousFilename?: string | null;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patchAvailable: boolean;
  patchTruncated: boolean;
};

export type RepositorySnapshotReport = {
  scope: "repository-tree-and-changed-file-blobs";
  status: "complete" | "partial" | "unavailable";
  baseSha: string;
  headSha: string;
  baseRepository: string;
  headRepository: string | null;
  baseTreeStatus: "complete" | "partial" | "unavailable";
  headTreeStatus: "complete" | "partial" | "unavailable";
  changedPathsConsidered: number;
  blobsFetched: number;
  bytesDownloaded: number;
  requestsUsed: number;
  reasons: string[];
  retryAt?: string;
};

export type CommitSummary = {
  sha: string;
  message: string;
  author: string;
};

export type Finding = {
  id: string;
  ruleId: string;
  title: string;
  description: string;
  severity: Severity;
  confidence: Confidence;
  filePath: string;
  line: number | null;
  recommendation: string;
};

export type TestSuggestion = {
  title: string;
  description: string;
  reason: string;
  files: string[];
};

export type ReviewReport = {
  source: "github" | "demo";
  generatedAt: string;
  pullRequest: PullRequestMetadata;
  files: ChangedFile[];
  commits: CommitSummary[];
  changeSummary: string;
  readiness: {
    status: "looks-reviewable" | "review-recommended" | "limited-data";
    label: string;
    rationale: string;
  };
  findings: Finding[];
  attentionFiles: string[];
  testSuggestions: TestSuggestion[];
  documentationConcerns: string[];
  checklist: string[];
  limitations: string[];
  repositorySnapshot?: RepositorySnapshotReport;
  symbolChanges?: SymbolAnalysisReport;
  dependencyImpact?: DependencyImpactReport;
  testDiscovery?: TestDiscoveryReport;
};

export type ApiErrorCode =
  | "INVALID_JSON"
  | "REQUEST_TOO_LARGE"
  | "INVALID_INPUT"
  | "INVALID_GITHUB_URL"
  | "NOT_FOUND"
  | "PRIVATE_REPOSITORY"
  | "RATE_LIMITED"
  | "GITHUB_AUTH_FAILED"
  | "GITHUB_UNAVAILABLE"
  | "GITHUB_RESPONSE_TOO_LARGE"
  | "GITHUB_RESPONSE_INVALID"
  | "PR_DATA_UNAVAILABLE"
  | "INTERNAL_ERROR";

export type ApiError = {
  error: {
    code: ApiErrorCode;
    message: string;
    retryAt?: string;
  };
};
