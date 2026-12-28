import { describe, expect, it } from "vitest";
import { analyzeSymbolChanges } from "@/lib/analysis/symbols";
import { analyzeDependencyImpact } from "@/lib/analysis/dependencies";
import type { SnapshotFileContent } from "@/lib/github/snapshot-types";
import type { ChangedFile, RepositorySnapshotReport } from "@/lib/types";

function makeSnapshotReport(
  status: RepositorySnapshotReport["status"] = "complete",
  reasons: string[] = [],
): RepositorySnapshotReport {
  return {
    scope: "repository-tree-and-changed-file-blobs",
    status,
    baseSha: "1111111111111111111111111111111111111111",
    headSha: "2222222222222222222222222222222222222222",
    baseRepository: "octocat/repo",
    headRepository: "octocat/repo",
    baseTreeStatus: status,
    headTreeStatus: status,
    changedPathsConsidered: 1,
    blobsFetched: status === "unavailable" ? 0 : 4,
    bytesDownloaded: status === "unavailable" ? 0 : 512,
    requestsUsed: status === "unavailable" ? 0 : 6,
    reasons,
  };
}

function runPipeline(params: {
  files: ChangedFile[];
  snapshotFiles: SnapshotFileContent[];
  snapshotReport?: RepositorySnapshotReport;
  limits?: Parameters<typeof analyzeDependencyImpact>[0]["limits"];
}) {
  const snapshotReport = params.snapshotReport ?? makeSnapshotReport("complete");
  const symbolChanges = analyzeSymbolChanges({
    files: params.files,
    patches: new Map(),
    snapshotFiles: params.snapshotFiles,
    snapshotReport,
  });
  return analyzeDependencyImpact({
    files: params.files,
    snapshotFiles: params.snapshotFiles,
    snapshotReport,
    symbolChanges,
    limits: params.limits,
  });
}

describe("dependency & impact tracing", () => {
  it("resolves named, default, and namespace imports with exact consumer symbols and source locations", () => {
    const files: ChangedFile[] = [
      {
        path: "src/math.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/math.ts",
        version: "base",
        content: [
          "export function add(a: number, b: number) { return a + b; }",
          "export default function multiply(a: number, b: number) { return a * b; }",
          "export function untouched() { return 0; }",
        ].join("\n"),
      },
      {
        path: "src/math.ts",
        version: "head",
        content: [
          "export function add(a: number, b: number) { return a + b + 1; }",
          "export default function multiply(a: number, b: number) { return a * b; }",
          "export function untouched() { return 0; }",
        ].join("\n"),
      },
      {
        path: "src/service.ts",
        version: "head",
        content: [
          "import { add } from './math';",
          "export function calculateTotal(x: number) {",
          "  return add(x, 10);",
          "}",
        ].join("\n"),
      },
      {
        path: "src/ns-consumer.ts",
        version: "head",
        content: [
          "import * as math from './math';",
          "export function run() {",
          "  return math.add(1, 2) + math.untouched();",
          "}",
        ].join("\n"),
      },
    ];

    const report = runPipeline({ files, snapshotFiles });

    expect(report.status).toBe("complete");
    expect(report.impactedFiles).toEqual(["src/ns-consumer.ts", "src/service.ts"]);
    expect(report.summary).toMatchObject({
      impactedFiles: 2,
      impactedSymbols: 1,
      directConsumers: 2,
      inferredConsumers: 0,
      unresolvedReferences: 0,
    });

    const addImpact = report.impactedSymbols.find((s) => s.symbolName === "add");
    expect(addImpact?.consumers).toEqual([
      expect.objectContaining({
        consumerFile: "src/service.ts",
        consumerSymbolName: "calculateTotal",
        classification: "direct",
        relationship: "named-import",
        dependencyPath: ["src/service.ts", "src/math.ts"],
        line: 3,
      }),
      expect.objectContaining({
        consumerFile: "src/ns-consumer.ts",
        consumerSymbolName: "run",
        classification: "direct",
        relationship: "namespace-import",
        dependencyPath: ["src/ns-consumer.ts", "src/math.ts"],
        line: 3,
      }),
    ]);
  });

  it("resolves TypeScript path aliases from tsconfig.json and barrel re-exports", () => {
    const files: ChangedFile[] = [
      {
        path: "src/core/format.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "tsconfig.json",
        version: "head",
        content: JSON.stringify({
          compilerOptions: {
            baseUrl: ".",
            paths: {
              "@core/*": ["src/core/*"],
            },
          },
        }),
      },
      {
        path: "src/core/format.ts",
        version: "base",
        content: "export function formatName(v: string) { return v; }",
      },
      {
        path: "src/core/format.ts",
        version: "head",
        content: "export function formatName(v: string) { return v.trim(); }",
      },
      {
        path: "src/core/index.ts",
        version: "head",
        content: "export { formatName as displayName } from './format';",
      },
      {
        path: "src/ui/Badge.tsx",
        version: "head",
        content: [
          "import { displayName } from '@core/index';",
          "export function Badge({ name }: { name: string }) {",
          "  return <span>{displayName(name)}</span>;",
          "}",
        ].join("\n"),
      },
    ];

    const report = runPipeline({ files, snapshotFiles });

    expect(report.status).toBe("complete");
    expect(report.impactedFiles).toEqual(["src/ui/Badge.tsx"]);
    expect(report.impactedSymbols[0]?.consumers[0]).toMatchObject({
      consumerFile: "src/ui/Badge.tsx",
      consumerSymbolName: "Badge",
      classification: "direct",
      dependencyPath: ["src/ui/Badge.tsx", "src/core/index.ts", "src/core/format.ts"],
      depth: 2,
      line: 3,
    });
  });

  it("avoids false positives from unrelated same-name symbols and shadowed locals", () => {
    const files: ChangedFile[] = [
      {
        path: "src/a.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/a.ts",
        version: "base",
        content: "export function compute() { return 1; }",
      },
      {
        path: "src/a.ts",
        version: "head",
        content: "export function compute() { return 2; }",
      },
      {
        path: "src/b.ts",
        version: "head",
        content: "export function compute() { return 99; }",
      },
      {
        path: "src/unrelated.ts",
        version: "head",
        content: [
          "import { compute } from './b';",
          "export function test() { return compute(); }",
        ].join("\n"),
      },
    ];

    const report = runPipeline({ files, snapshotFiles });
    expect(report.impactedFiles).toEqual([]);
    expect(report.summary.directConsumers).toBe(0);
  });

  it("classifies ambiguous wildcard re-exports as inferred and dynamic non-literal imports as unresolved", () => {
    const files: ChangedFile[] = [
      {
        path: "src/left.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/left.ts",
        version: "base",
        content: "export function shared() { return 'a'; }",
      },
      {
        path: "src/left.ts",
        version: "head",
        content: "export function shared() { return 'b'; }",
      },
      {
        path: "src/right.ts",
        version: "head",
        content: "export { shared } from './left';",
      },
      {
        path: "src/barrel.ts",
        version: "head",
        content: [
          "export * from './left';",
          "export * from './right';",
        ].join("\n"),
      },
      {
        path: "src/app.ts",
        version: "head",
        content: [
          "import { shared } from './barrel';",
          "export async function load(name: string) {",
          "  await import(name);",
          "  return shared();",
          "}",
        ].join("\n"),
      },
    ];

    const report = runPipeline({ files, snapshotFiles });
    expect(report.status).toBe("partial");
    expect(report.summary.inferredConsumers).toBeGreaterThanOrEqual(1);
    expect(report.impactedSymbols[0]?.consumers[0]).toMatchObject({
      classification: "inferred",
      reason: "ambiguous-wildcard-reexport",
    });
    expect(report.unresolvedReferences).toEqual([
      expect.objectContaining({
        sourceFile: "src/app.ts",
        relationship: "dynamic-import",
        classification: "unresolved",
        reason: "dynamic-non-literal-import",
      }),
    ]);
  });

  it("terminates cleanly on re-export cycles", () => {
    const files: ChangedFile[] = [
      {
        path: "src/target.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/target.ts",
        version: "base",
        content: "export function ping() { return 1; }",
      },
      {
        path: "src/target.ts",
        version: "head",
        content: "export function ping() { return 2; }",
      },
      {
        path: "src/cycle-a.ts",
        version: "head",
        content: "export * from './cycle-b';",
      },
      {
        path: "src/cycle-b.ts",
        version: "head",
        content: "export * from './cycle-a';",
      },
      {
        path: "src/caller.ts",
        version: "head",
        content: "import { ping } from './cycle-a'; export const x = ping();",
      },
    ];

    const report = runPipeline({ files, snapshotFiles });
    expect(report.reasons).toContain("reexport-cycle-detected");
    expect(report.impactedFiles).toEqual([]);
  });

  it("flags stale imports pointing to a renamed file's previous path as inferred", () => {
    const files: ChangedFile[] = [
      {
        path: "src/new-util.ts",
        previousFilename: "src/old-util.ts",
        status: "renamed",
        additions: 1,
        deletions: 1,
        changes: 2,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/old-util.ts",
        version: "base",
        content: "export function helper() { return 1; }",
      },
      {
        path: "src/new-util.ts",
        version: "head",
        content: "export function helper() { return 2; }",
      },
      {
        path: "src/stale-consumer.ts",
        version: "head",
        content: [
          "import { helper } from './old-util';",
          "export const value = helper();",
        ].join("\n"),
      },
    ];

    const report = runPipeline({ files, snapshotFiles });
    expect(report.impactedSymbols[0]?.consumers[0]).toMatchObject({
      consumerFile: "src/stale-consumer.ts",
      classification: "inferred",
      reason: "stale-import-after-rename",
    });
  });

  it("reports missing snapshot targets as unresolved and unavailable snapshots as unavailable", () => {
    const unavailable = runPipeline({
      files: [
        {
          path: "src/a.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          changes: 1,
          patchAvailable: false,
          patchTruncated: false,
        },
      ],
      snapshotFiles: [],
      snapshotReport: makeSnapshotReport("unavailable", ["rate-limited"]),
    });
    expect(unavailable.status).toBe("unavailable");
    expect(unavailable.reasons).toContain("rate-limited");

    const missingTarget = runPipeline({
      files: [
        {
          path: "src/a.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          changes: 2,
          patchAvailable: false,
          patchTruncated: false,
        },
      ],
      snapshotFiles: [
        {
          path: "src/a.ts",
          version: "base",
          content: "import { x } from './missing'; export const a = x;",
        },
        {
          path: "src/a.ts",
          version: "head",
          content: "import { x } from './missing'; export const a = x + 1;",
        },
      ],
    });
    expect(missingTarget.status).toBe("partial");
    expect(missingTarget.unresolvedReferences).toEqual([
      expect.objectContaining({
        sourceFile: "src/a.ts",
        specifier: "./missing",
        classification: "unresolved",
        reason: "target-not-in-snapshot",
      }),
    ]);
  });

  it("enforces file, depth, and reference budgets with partial status", () => {
    const files: ChangedFile[] = [
      {
        path: "src/a.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        changes: 2,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/a.ts",
        version: "base",
        content: "export function fn() { return 1; }",
      },
      {
        path: "src/a.ts",
        version: "head",
        content: "export function fn() { return 2; }",
      },
      {
        path: "src/b.ts",
        version: "head",
        content: "import { fn } from './a'; export const v = fn() + fn();",
      },
    ];

    const fileBudgetReport = runPipeline({
      files,
      snapshotFiles,
      limits: { maxFiles: 1 },
    });
    expect(fileBudgetReport.status).toBe("partial");
    expect(fileBudgetReport.reasons).toContain("file-budget");

    const refBudgetReport = runPipeline({
      files,
      snapshotFiles,
      limits: { maxReferences: 1 },
    });
    expect(refBudgetReport.status).toBe("partial");
    expect(refBudgetReport.reasons).toContain("reference-budget");
  });
});
