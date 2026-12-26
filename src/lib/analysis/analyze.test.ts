import { describe, expect, it } from "vitest";
import { analyzePullRequest } from "@/lib/analysis/analyze";
import type {
  ChangedFile,
  PullRequestMetadata,
  ReviewReport,
} from "@/lib/types";

const pullRequest: PullRequestMetadata = {
  url: "https://github.com/example/project/pull/3",
  number: 3,
  repository: "example/project",
  title: "Update order handling",
  body: null,
  author: "contributor",
  authorAvatar: null,
  state: "open",
  draft: false,
  merged: false,
  baseBranch: "main",
  headBranch: "feature/orders",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-02T00:00:00Z",
  additions: 3,
  deletions: 0,
  changedFiles: 1,
  commitCount: 1,
};

function changedFile(path = "src/api/orders.ts"): ChangedFile {
  return {
    path,
    status: "modified",
    additions: 3,
    deletions: 0,
    changes: 3,
    patchAvailable: true,
    patchTruncated: false,
  };
}

function analyzePatch(
  patch: string,
  path = "src/api/orders.ts",
): ReviewReport {
  const file = changedFile(path);
  return analyzePullRequest({
    source: "github",
    pullRequest,
    files: [file],
    patches: new Map([[file.path, patch]]),
    commits: [],
  });
}

describe("analyzePullRequest", () => {
  it("flags SQL interpolation and empty catches with exact added-line references", () => {
    const report = analyzePatch(
      [
        "@@ -1,2 +1,5 @@",
        "+const sql = `SELECT * FROM orders WHERE id = '${orderId}'`;",
        "+try {",
        "+  return await db.query(sql);",
        "+} catch (error) {}",
        "+}",
      ].join("\n"),
    );

    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "sql-string-interpolation",
          severity: "medium",
          filePath: "src/api/orders.ts",
          line: 1,
          confidence: "potential",
        }),
        expect.objectContaining({
          ruleId: "empty-catch",
          severity: "medium",
          line: 4,
          confidence: "observed",
        }),
      ]),
    );
    expect(report.readiness.status).toBe("review-recommended");
    expect(report.testSuggestions.length).toBeGreaterThan(0);
  });

  it("detects credential-shaped text without echoing the value", () => {
    const syntheticCredential = `ghp_${"A".repeat(36)}`;
    const report = analyzePatch(
      `@@ -1 +1,2 @@\n+const token = "${syntheticCredential}";`,
    );

    expect(report.findings[0]).toMatchObject({
      ruleId: "credential-pattern",
      severity: "high",
      confidence: "observed",
      line: 1,
    });
    expect(JSON.stringify(report)).not.toContain(syntheticCredential);
  });

  it("flags unquoted sensitive assignments as potential risks", () => {
    const report = analyzePatch(
      "@@ -1 +1,2 @@\n+api_key: 12345678abcdef",
      "config/settings.yml",
    );

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        ruleId: "literal-secret-assignment",
        severity: "medium",
        confidence: "potential",
        line: 1,
      }),
    );
  });

  it("keeps generic dynamic-code patterns at potential-risk severity", () => {
    const report = analyzePatch("@@ -1 +1,2 @@\n+eval(input);");

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        ruleId: "dynamic-code-execution",
        severity: "medium",
        confidence: "potential",
        line: 1,
      }),
    );
  });

  it("reports limited data when source patches are absent", () => {
    const file = { ...changedFile(), patchAvailable: false };
    const report = analyzePullRequest({
      source: "github",
      pullRequest,
      files: [file],
      patches: new Map(),
      commits: [],
    });

    expect(report.readiness.status).toBe("limited-data");
    expect(report.attentionFiles).toContain(file.path);
    expect(report.limitations.join(" ")).toContain("had no usable patch");
  });

  it("marks unknown file types and unparseable patches as limited data", () => {
    const file = {
      ...changedFile("assets/generated.unknown"),
      patchAvailable: true,
    };
    const report = analyzePullRequest({
      source: "github",
      pullRequest,
      files: [file],
      patches: new Map([[file.path, "not a unified diff"]]),
      commits: [],
    });

    expect(report.readiness.status).toBe("limited-data");
    expect(report.attentionFiles).toContain(file.path);
    expect(report.files[0].patchAvailable).toBe(false);
    expect(report.limitations.join(" ")).toContain("no usable patch");
  });

  it("checks workflow trigger context while referencing the changed checkout line", () => {
    const report = analyzePatch(
      [
        "@@ -1,5 +1,6 @@",
        " on:",
        "   pull_request_target:",
        " jobs:",
        "   test:",
        "+    - uses: actions/checkout@v4",
        "       with:",
        "         ref: ${{ github.event.pull_request.head.sha }}",
      ].join("\n"),
      ".github/workflows/ci.yml",
    );

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        ruleId: "untrusted-pr-workflow-checkout",
        filePath: ".github/workflows/ci.yml",
        line: 5,
      }),
    );
  });

  it("checks added privileged triggers against unchanged checkout context", () => {
    const report = analyzePatch(
      [
        "@@ -1,4 +1,5 @@",
        " jobs:",
        "   test:",
        "     steps:",
        "       - uses: actions/checkout@v4",
        "+on:",
        "+  pull_request_target:",
        "         ref: ${{ github.event.pull_request.head.sha }}",
      ].join("\n"),
      ".github/workflows/ci.yml",
    );

    expect(report.findings).toContainEqual(
      expect.objectContaining({
        ruleId: "untrusted-pr-workflow-checkout",
        line: 6,
      }),
    );
  });

  it("does not treat deleted workflow trigger lines as active risk context", () => {
    const report = analyzePatch(
      [
        "@@ -1,5 +1,5 @@",
        "-  pull_request_target:",
        "+  pull_request:",
        " jobs:",
        "   test:",
        "-      - uses: actions/checkout@v3",
        "+      - uses: actions/checkout@v4",
        "         ref: ${{ github.event.pull_request.head.sha }}",
      ].join("\n"),
      ".github/workflows/ci.yml",
    );

    expect(report.findings).not.toContainEqual(
      expect.objectContaining({ ruleId: "untrusted-pr-workflow-checkout" }),
    );
  });

  it("does not flag Python handlers that contain real handling code", () => {
    const report = analyzePatch(
      [
        "@@ -1,3 +1,4 @@",
        "+try:",
        "+    run_task()",
        "+except Exception:",
        "+    log.error('task failed')",
      ].join("\n"),
      "src/jobs/worker.py",
    );

    expect(report.findings).not.toContainEqual(
      expect.objectContaining({ ruleId: "empty-except" }),
    );
  });

  it("uses GitHub PR metadata for line-change totals", () => {
    const file = changedFile();
    const report = analyzePullRequest({
      source: "github",
      pullRequest: { ...pullRequest, additions: 120, deletions: 17 },
      files: [file],
      patches: new Map([[file.path, "@@ -1 +1 @@\n-old\n+new"]]),
      commits: [],
    });

    expect(report.changeSummary).toContain("+120 / −17 lines");
  });

  it("reports truncated commit history as a data limitation", () => {
    const file = changedFile();
    const report = analyzePullRequest({
      source: "github",
      pullRequest,
      files: [file],
      patches: new Map([[file.path, "@@ -1 +1 @@\n-old\n+new"]]),
      commits: [],
      limitedCommits: true,
    });

    expect(report.readiness.status).toBe("limited-data");
    expect(report.limitations.join(" ")).toContain("Commit details were capped");
  });

  it("does not claim coverage when no tests change", () => {
    const report = analyzePatch("@@ -1 +1,2 @@\n+export const answer = 42;");

    expect(report.documentationConcerns.join(" ")).toContain(
      "not a coverage measurement",
    );
    expect(report.limitations.join(" ")).toContain(
      "or calculate test coverage",
    );
  });
});
