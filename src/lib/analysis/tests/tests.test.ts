import { describe, expect, it } from "vitest";
import { analyzeDependencyImpact } from "@/lib/analysis/dependencies";
import { analyzeSymbolChanges } from "@/lib/analysis/symbols";
import {
  discoverRelevantTests,
  extractProductionStem,
  hasConventionMatch,
  isProductionSourceFile,
  isTestFilePath,
} from "@/lib/analysis/tests";
import type { SnapshotFileContent } from "@/lib/github/snapshot-types";
import type { ChangedFile, RepositorySnapshotReport } from "@/lib/types";

function makeSnapshotReport(
  status: RepositorySnapshotReport["status"] = "complete",
  reasons: string[] = [],
  headTreeStatus: RepositorySnapshotReport["headTreeStatus"] = status,
): RepositorySnapshotReport {
  return {
    scope: "repository-tree-and-changed-file-blobs",
    status,
    baseSha: "1111111111111111111111111111111111111111",
    headSha: "2222222222222222222222222222222222222222",
    baseRepository: "octocat/repo",
    headRepository: "octocat/repo",
    baseTreeStatus: status,
    headTreeStatus,
    changedPathsConsidered: 2,
    blobsFetched: status === "unavailable" ? 0 : 4,
    bytesDownloaded: status === "unavailable" ? 0 : 512,
    requestsUsed: status === "unavailable" ? 0 : 6,
    reasons,
  };
}

describe("Phase 4 repository-aware test discovery", () => {
  it("identifies test file conventions and production stems accurately", () => {
    expect(isTestFilePath("src/services/missionService.test.ts")).toBe(true);
    expect(isTestFilePath("src/ui/Badge.spec.tsx")).toBe(true);
    expect(isTestFilePath("src/__tests__/reflection.ts")).toBe(true);
    expect(isTestFilePath("tests/integration/journey.js")).toBe(true);
    expect(isTestFilePath("src/services/missionService.ts")).toBe(false);
    expect(isProductionSourceFile("src/services/missionService.ts")).toBe(true);
    expect(isProductionSourceFile("README.md")).toBe(false);

    expect(extractProductionStem("src/services/schemaValidation.test.ts")).toBe(
      "schemavalidation",
    );
    expect(
      hasConventionMatch(
        "src/services/schemaValidation.test.ts",
        "src/services/schemaValidation.ts",
      ),
    ).toEqual({ matched: true, kind: "naming-convention" });
    expect(
      hasConventionMatch(
        "src/__tests__/reflection.test.ts",
        "src/lib/reflection.ts",
      ),
    ).toEqual({ matched: true, kind: "directory-proximity" });
  });

  it("ranks direct static import/symbol references above inferred transitive and PR-changed tests", () => {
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
      {
        path: "src/standalone.test.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        changes: 1,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/math.ts",
        version: "base",
        content: "export function add(a: number, b: number) { return a + b; }",
      },
      {
        path: "src/math.ts",
        version: "head",
        content: "export function add(a: number, b: number) { return a + b + 1; }",
      },
      {
        path: "src/service.ts",
        version: "head",
        content:
          "import { add } from './math'; export function calc() { return add(1, 2); }",
      },
      {
        path: "src/math.test.ts",
        version: "head",
        content: [
          "import { add } from './math';",
          "it('adds', () => { expect(add(1, 2)).toBe(4); });",
        ].join("\n"),
      },
      {
        path: "src/service.test.ts",
        version: "head",
        content: [
          "import { calc } from './service';",
          "it('calcs', () => { expect(calc()).toBe(4); });",
        ].join("\n"),
      },
      {
        path: "src/standalone.test.ts",
        version: "head",
        content: "it('standalone', () => { expect(true).toBe(true); });",
      },
      {
        path: "src/unrelated.test.ts",
        version: "head",
        content: "it('unrelated', () => { expect(1).toBe(1); });",
      },
    ];

    const snapshotReport = makeSnapshotReport("complete");
    const symbolChanges = analyzeSymbolChanges({
      files,
      patches: new Map(),
      snapshotFiles,
      snapshotReport,
    });
    const dependencyImpact = analyzeDependencyImpact({
      files,
      snapshotFiles,
      snapshotReport,
      symbolChanges,
    });
    const discovery = discoverRelevantTests({
      files,
      snapshotFiles,
      snapshotReport,
      symbolChanges,
      dependencyImpact,
      headTreePaths: snapshotFiles
        .filter((f) => f.version === "head")
        .map((f) => f.path),
    });

    expect(discovery.status).toBe("complete");
    expect(discovery.totalRepositoryTestFiles).toBe(4);
    expect(discovery.snapshotTestFilesAnalyzed).toBe(4);
    expect(discovery.missingFromSnapshot).toEqual([]);
    expect(discovery.candidates.map((c) => c.testFile)).toEqual([
      "src/math.test.ts",
      "src/service.test.ts",
      "src/standalone.test.ts",
    ]);

    expect(discovery.candidates[0]).toMatchObject({
      testFile: "src/math.test.ts",
      strength: "direct",
      inSnapshot: true,
      relatedProductionFiles: ["src/math.ts"],
      relatedSymbols: ["add"],
    });
    expect(discovery.candidates[1]).toMatchObject({
      testFile: "src/service.test.ts",
      strength: "inferred",
      inSnapshot: true,
      relatedProductionFiles: ["src/service.ts"],
    });
    expect(discovery.candidates[2]).toMatchObject({
      testFile: "src/standalone.test.ts",
      strength: "inferred",
      changedInPr: true,
    });
  });

  it("discovers missing test files from headTreePaths as weak candidates with explicit limitations", () => {
    const files: ChangedFile[] = [
      {
        path: "src/services/schemaValidation.ts",
        status: "modified",
        additions: 2,
        deletions: 1,
        changes: 3,
        patchAvailable: false,
        patchTruncated: false,
      },
      {
        path: "src/services/schemaValidation.test.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        changes: 1,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const snapshotFiles: SnapshotFileContent[] = [
      {
        path: "src/services/schemaValidation.ts",
        version: "base",
        content: "export function validate() { return true; }",
      },
      {
        path: "src/services/schemaValidation.ts",
        version: "head",
        content: "export function validate() { return false; }",
      },
    ];

    const snapshotReport = makeSnapshotReport("partial", ["file-budget"], "complete");
    const discovery = discoverRelevantTests({
      files,
      snapshotFiles,
      snapshotReport,
      headTreePaths: [
        "src/services/schemaValidation.ts",
        "src/services/schemaValidation.test.ts",
        "src/__tests__/otherUnfetched.test.ts",
      ],
    });

    expect(discovery.status).toBe("partial");
    expect(discovery.missingFromSnapshot).toEqual([
      "src/__tests__/otherUnfetched.test.ts",
      "src/services/schemaValidation.test.ts",
    ]);
    expect(discovery.limitations).toEqual(
      expect.arrayContaining([
        "snapshot-partial",
        "file-budget",
        "some-test-files-excluded-from-snapshot",
      ]),
    );

    const candidate = discovery.candidates.find(
      (c) => c.testFile === "src/services/schemaValidation.test.ts",
    );
    expect(candidate).toMatchObject({
      inSnapshot: false,
      changedInPr: true,
      strength: "inferred",
      relatedProductionFiles: ["src/services/schemaValidation.ts"],
      limitations: ["test-file-not-in-snapshot"],
    });
    expect(candidate?.evidence.some((e) => e.kind === "naming-convention")).toBe(
      true,
    );
  });

  it("classifies convention-only untouched missing tests as weak and never claims coverage", () => {
    const files: ChangedFile[] = [
      {
        path: "src/lib/reflection.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        changes: 1,
        patchAvailable: false,
        patchTruncated: false,
      },
    ];

    const discovery = discoverRelevantTests({
      files,
      snapshotFiles: [],
      snapshotReport: makeSnapshotReport("partial", ["rate-limited"], "complete"),
      headTreePaths: [
        "src/lib/reflection.ts",
        "src/lib/reflection.test.ts",
      ],
    });

    expect(discovery.status).toBe("partial");
    expect(discovery.candidates).toEqual([
      expect.objectContaining({
        testFile: "src/lib/reflection.test.ts",
        strength: "weak",
        inSnapshot: false,
        changedInPr: false,
        limitations: ["test-file-not-in-snapshot"],
      }),
    ]);
  });

  it("returns unavailable when snapshot and tree are unavailable with no test candidates", () => {
    const discovery = discoverRelevantTests({
      files: [
        {
          path: "README.md",
          status: "modified",
          additions: 1,
          deletions: 0,
          changes: 1,
          patchAvailable: false,
          patchTruncated: false,
        },
      ],
      snapshotFiles: [],
      snapshotReport: makeSnapshotReport("unavailable", ["rate-limited"], "unavailable"),
    });

    expect(discovery.status).toBe("unavailable");
    expect(discovery.candidates).toEqual([]);
    expect(discovery.limitations).toContain("rate-limited");
  });
});
