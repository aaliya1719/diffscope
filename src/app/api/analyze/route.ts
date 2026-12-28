import { z } from "zod";
import { analyzePullRequest } from "@/lib/analysis/analyze";
import {
  DEFAULT_DEPENDENCY_LIMITS,
  analyzeDependencyImpact,
} from "@/lib/analysis/dependencies";
import { analyzeSymbolChanges } from "@/lib/analysis/symbols";
import { discoverRelevantTests } from "@/lib/analysis/tests";
import { createDemoReport } from "@/lib/demo";
import { DiffScopeError } from "@/lib/github/errors";
import { getPullRequestData } from "@/lib/github/client";
import { parsePullRequestUrl } from "@/lib/github/parse-url";
import {
  DEFAULT_SNAPSHOT_LIMITS,
  SnapshotConfigurationError,
  readSnapshotLimits,
} from "@/lib/github/snapshot-budget";
import {
  acquireRepositorySnapshot,
  unavailableSnapshotReport,
} from "@/lib/github/snapshot";

const requestSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("demo") }).strict(),
  z
    .object({
      mode: z.literal("github"),
      url: z.string().trim().min(1).max(2_000),
    })
    .strict(),
]);
const MAX_REQUEST_BODY_BYTES = 4_096;

function jsonError(
  code: string,
  message: string,
  status: number,
  retryAt?: string,
) {
  return Response.json(
    { error: { code, message, ...(retryAt ? { retryAt } : {}) } },
    { status },
  );
}

async function readRequestJson(request: Request): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
    throw new DiffScopeError(
      "REQUEST_TOO_LARGE",
      "Request body exceeds the 4 KB limit.",
      413,
    );
  }

  const reader = request.body?.getReader();
  if (!reader) {
    throw new DiffScopeError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      400,
    );
  }

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_REQUEST_BODY_BYTES) {
        await reader.cancel().catch((error: unknown) => {
          console.warn("Could not cancel an oversized request body:", error);
        });
        throw new DiffScopeError(
          "REQUEST_TOO_LARGE",
          "Request body exceeds the 4 KB limit.",
          413,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new DiffScopeError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      400,
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readRequestJson(request);
  } catch (error) {
    if (error instanceof DiffScopeError) {
      return jsonError(error.code, error.message, error.status);
    }
    console.error("DiffScope could not read an analysis request:", error);
    return jsonError("INVALID_JSON", "Request body must be valid JSON.", 400);
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(
      "INVALID_INPUT",
      "Choose demo mode or provide a public GitHub pull request URL.",
      400,
    );
  }

  if (parsed.data.mode === "demo") {
    return Response.json(createDemoReport());
  }

  const pullRequestInput = parsePullRequestUrl(parsed.data.url);
  if (!pullRequestInput) {
    return jsonError(
      "INVALID_GITHUB_URL",
      "Enter a URL in the form https://github.com/owner/repository/pull/123.",
      400,
    );
  }

  const analysisStartedAt = Date.now();
  let snapshotLimits: ReturnType<typeof readSnapshotLimits> | null = null;
  let snapshotConfigurationInvalid = false;
  try {
    snapshotLimits = readSnapshotLimits();
  } catch (error) {
    if (!(error instanceof SnapshotConfigurationError)) throw error;
    snapshotConfigurationInvalid = true;
  }
  const deadlineAt =
    analysisStartedAt +
    (snapshotLimits?.maxDurationMs ??
      DEFAULT_SNAPSHOT_LIMITS.maxDurationMs);

  try {
    const data = await getPullRequestData(pullRequestInput, deadlineAt);
    if (data.files.length === 0 && data.metadata.changedFiles > 0) {
      throw new DiffScopeError(
        "PR_DATA_UNAVAILABLE",
        "GitHub did not return changed-file data for this pull request.",
        502,
      );
    }

    const report = analyzePullRequest({
      source: "github",
      pullRequest: data.metadata,
      files: data.files,
      patches: data.patches,
      commits: data.commits,
      limitedFiles: data.limitedFiles,
      limitedPatch: data.limitedPatch,
      limitedCommits: data.limitedCommits,
      limitedMetadata: data.limitedMetadata,
    });

    if (snapshotLimits) {
      const snapshot = await acquireRepositorySnapshot(
        data.snapshotInput,
        snapshotLimits,
        analysisStartedAt,
      );
      report.repositorySnapshot = snapshot.report;
      report.symbolChanges = analyzeSymbolChanges({
        files: data.files,
        patches: data.patches,
        snapshotFiles: snapshot.files,
        snapshotReport: snapshot.report,
      });
      try {
        report.dependencyImpact = analyzeDependencyImpact({
          files: data.files,
          snapshotFiles: snapshot.files,
          snapshotReport: snapshot.report,
          symbolChanges: report.symbolChanges,
        });
      } catch (depError) {
        console.warn("DiffScope dependency impact analysis failed:", depError);
        report.dependencyImpact = {
          status: "unavailable",
          filesAnalyzed: 0,
          filesSkipped: data.files.length,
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
          limits: { ...DEFAULT_DEPENDENCY_LIMITS },
          reasons: ["dependency-analysis-failed"],
        };
      }
      try {
        report.testDiscovery = discoverRelevantTests({
          files: data.files,
          snapshotFiles: snapshot.files,
          snapshotReport: snapshot.report,
          symbolChanges: report.symbolChanges,
          dependencyImpact: report.dependencyImpact,
          headTreePaths: snapshot.headTreePaths,
        });
      } catch (testError) {
        console.warn("DiffScope test discovery failed:", testError);
        report.testDiscovery = {
          status: "unavailable",
          totalRepositoryTestFiles: 0,
          snapshotTestFilesAnalyzed: 0,
          candidates: [],
          missingFromSnapshot: [],
          limitations: ["test-discovery-failed"],
        };
      }
      if (snapshot.report.status !== "complete") {
        report.limitations.push(
          `Repository snapshot is ${snapshot.report.status}; deterministic findings are based on the pull request diff only.`,
        );
      }
    } else if (snapshotConfigurationInvalid) {
      report.repositorySnapshot = unavailableSnapshotReport(
        data.snapshotInput,
        "invalid-resource-budget-configuration",
      );
      report.symbolChanges = analyzeSymbolChanges({
        files: data.files,
        patches: data.patches,
        snapshotFiles: [],
        snapshotReport: report.repositorySnapshot,
      });
      report.dependencyImpact = analyzeDependencyImpact({
        files: data.files,
        snapshotFiles: [],
        snapshotReport: report.repositorySnapshot,
        symbolChanges: report.symbolChanges,
      });
      report.testDiscovery = discoverRelevantTests({
        files: data.files,
        snapshotFiles: [],
        snapshotReport: report.repositorySnapshot,
        symbolChanges: report.symbolChanges,
        dependencyImpact: report.dependencyImpact,
      });
      report.limitations.push(
        "Repository snapshot is unavailable because its resource-budget configuration is invalid; deterministic findings are based on the pull request diff only.",
      );
    }

    return Response.json(report);
  } catch (error) {
    if (error instanceof DiffScopeError) {
      return jsonError(error.code, error.message, error.status, error.retryAt);
    }
    console.error("DiffScope pull request analysis failed:", error);
    return jsonError(
      "INTERNAL_ERROR",
      "DiffScope could not complete this analysis. Please try again.",
      500,
    );
  }
}
