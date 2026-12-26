import { analyzePullRequest } from "@/lib/analysis/analyze";
import type { ChangedFile, CommitSummary, PullRequestMetadata } from "@/lib/types";

const pullRequest: PullRequestMetadata = {
  url: "https://github.com/harbor-labs/streamline/pull/42",
  number: 42,
  repository: "harbor-labs/streamline",
  title: "Add order lookup endpoint",
  body: "Adds a small lookup endpoint and updates the CI workflow permissions.",
  author: "morgan-lee",
  authorAvatar: null,
  state: "open",
  draft: false,
  merged: false,
  baseBranch: "main",
  headBranch: "feat/order-lookup",
  createdAt: "2026-10-21T09:30:00Z",
  updatedAt: "2026-10-22T15:18:00Z",
  additions: 10,
  deletions: 2,
  changedFiles: 2,
  commitCount: 2,
};

const files: ChangedFile[] = [
  {
    path: "src/api/orders.ts",
    status: "modified",
    additions: 8,
    deletions: 2,
    changes: 10,
    patchAvailable: true,
    patchTruncated: false,
  },
  {
    path: ".github/workflows/ci.yml",
    status: "modified",
    additions: 2,
    deletions: 0,
    changes: 2,
    patchAvailable: true,
    patchTruncated: false,
  },
];

const patches = new Map([
  [
    "src/api/orders.ts",
    [
      "@@ -1,4 +1,10 @@",
      " import { db } from \"../db\";",
      "+",
      "+export async function findOrder(orderId: string) {",
      "+  const query = `SELECT * FROM orders WHERE id = '${orderId}'`;",
      "+  try {",
      "+    return await db.query(query);",
      "+  } catch (error) {}",
      "+}",
    ].join("\n"),
  ],
  [
    ".github/workflows/ci.yml",
    [
      "@@ -1,3 +1,5 @@",
      " name: CI",
      "+permissions: write-all",
      "+concurrency: ci-${{ github.ref }}",
      " on: [pull_request]",
    ].join("\n"),
  ],
]);

const commits: CommitSummary[] = [
  {
    sha: "a1b2c3d",
    message: "Add order lookup endpoint",
    author: "morgan-lee",
  },
  {
    sha: "d4e5f6a",
    message: "Update CI workflow permissions",
    author: "morgan-lee",
  },
];

export function createDemoReport() {
  return analyzePullRequest({
    source: "demo",
    pullRequest,
    files,
    patches,
    commits,
  });
}
