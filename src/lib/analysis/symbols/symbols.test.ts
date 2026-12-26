import { describe, expect, it } from "vitest";
import {
  analyzeSymbolChanges,
  compareFileSymbols,
  extractSymbolsFromSource,
} from "@/lib/analysis/symbols";
import type { RepositorySnapshotReport } from "@/lib/types";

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
    blobsFetched: status === "unavailable" ? 0 : 2,
    bytesDownloaded: status === "unavailable" ? 0 : 256,
    requestsUsed: status === "unavailable" ? 0 : 4,
    reasons,
  };
}

describe("AST-based symbol extraction and comparison", () => {
  it("detects added, modified, removed, and unchanged functions without flagging untouched symbols", () => {
    const base = [
      "export function keepUnchanged(x: number): number {",
      "  return x + 1;",
      "}",
      "",
      "export function modifyMe(a: number): number {",
      "  return a * 2;",
      "}",
      "",
      "function removeMe(): void {",
      "  console.log('bye');",
      "}",
    ].join("\n");

    const head = [
      "export function keepUnchanged(x: number): number {",
      "  return x + 1;",
      "}",
      "",
      "export function modifyMe(a: number): number {",
      "  return a * 3;",
      "}",
      "",
      "export const addMe = (value: string): string => {",
      "  return value.trim();",
      "};",
    ].join("\n");

    const patch = [
      "@@ -5,7 +5,7 @@ export function keepUnchanged(x: number): number {",
      " export function modifyMe(a: number): number {",
      "-  return a * 2;",
      "+  return a * 3;",
      " }",
      "-function removeMe(): void {",
      "-  console.log('bye');",
      "-}",
      "+export const addMe = (value: string): string => {",
      "+  return value.trim();",
      "+};",
    ].join("\n");

    const result = compareFileSymbols({
      filePath: "src/math.ts",
      previousFilePath: null,
      fileStatus: "modified",
      baseExtraction: extractSymbolsFromSource("src/math.ts", base),
      headExtraction: extractSymbolsFromSource("src/math.ts", head),
      patch,
    });

    expect(result.status).toBe("analyzed");
    expect(result.unchangedCount).toBe(1);
    expect(
      result.changes.map((c) => ({
        name: c.name,
        status: c.status,
        diffMapping: c.diffMapping,
      })),
    ).toEqual([
      { name: "modifyMe", status: "modified", diffMapping: "body" },
      { name: "addMe", status: "added", diffMapping: "direct" },
      { name: "removeMe", status: "removed", diffMapping: "direct" },
    ]);
  });

  it("extracts classes, constructors, and methods without marking the whole class modified when only one method changes", () => {
    const base = [
      "export class Calculator {",
      "  constructor(private readonly factor: number) {}",
      "  add(a: number, b: number): number {",
      "    return a + b;",
      "  }",
      "  scale(a: number): number {",
      "    return a * this.factor;",
      "  }",
      "}",
    ].join("\n");

    const head = [
      "export class Calculator {",
      "  constructor(private readonly factor: number) {}",
      "  add(a: number, b: number): number {",
      "    return a + b;",
      "  }",
      "  scale(a: number): number {",
      "    return a * this.factor + 1;",
      "  }",
      "}",
    ].join("\n");

    const patch = [
      "@@ -6,3 +6,3 @@ export class Calculator {",
      "   scale(a: number): number {",
      "-    return a * this.factor;",
      "+    return a * this.factor + 1;",
      "   }",
    ].join("\n");

    const result = compareFileSymbols({
      filePath: "src/calc.ts",
      previousFilePath: null,
      fileStatus: "modified",
      baseExtraction: extractSymbolsFromSource("src/calc.ts", base),
      headExtraction: extractSymbolsFromSource("src/calc.ts", head),
      patch,
    });

    expect(result.unchangedCount).toBe(3); // Calculator, constructor, add
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({
      name: "scale",
      kind: "method",
      parentName: "Calculator",
      status: "modified",
      diffMapping: "body",
      changedLines: [7],
    });
  });

  it("identifies React components including memo/forwardRef wrappers in TSX and JSX", () => {
    const source = [
      "import React, { memo } from 'react';",
      "export function Header({ title }: { title: string }) {",
      "  return <h1>{title}</h1>;",
      "}",
      "export const Card = memo(({ body }: { body: string }) => {",
      "  return <section>{body}</section>;",
      "});",
    ].join("\n");

    const extraction = extractSymbolsFromSource("src/ui.tsx", source);
    expect(extraction.supported).toBe(true);
    expect(extraction.symbols).toHaveLength(2);
    expect(extraction.symbols[0]).toMatchObject({
      name: "Header",
      kind: "component",
      exported: true,
      exportKind: "named",
    });
    expect(extraction.symbols[1]).toMatchObject({
      name: "Card",
      kind: "component",
      exported: true,
      exportKind: "named",
    });
  });

  it("handles exported vs non-exported declarations, anonymous default exports, and re-exports", () => {
    const source = [
      "function internalHelper() { return 1; }",
      "function lateExport() { return 2; }",
      "export { lateExport };",
      "export { foo as bar } from './other';",
      "export default () => <div>Hello</div>;",
    ].join("\n");

    const extraction = extractSymbolsFromSource("src/exports.jsx", source);
    expect(extraction.symbols.map((s) => ({
      name: s.name,
      kind: s.kind,
      exported: s.exported,
      exportKind: s.exportKind,
      isAnonymous: s.isAnonymous,
    }))).toEqual([
      {
        name: "internalHelper",
        kind: "function",
        exported: false,
        exportKind: "none",
        isAnonymous: false,
      },
      {
        name: "lateExport",
        kind: "function",
        exported: true,
        exportKind: "named",
        isAnonymous: false,
      },
      {
        name: "reexport:./other",
        kind: "reexport",
        exported: true,
        exportKind: "reexport",
        isAnonymous: false,
      },
      {
        name: "(default export)",
        kind: "component",
        exported: true,
        exportKind: "default",
        isAnonymous: true,
      },
    ]);
  });

  it("captures nested declarations with parent references and handles generic & overloaded functions", () => {
    const base = [
      "export function format<T>(value: T): string;",
      "export function format(value: unknown): string {",
      "  function inner(v: unknown) {",
      "    return String(v);",
      "  }",
      "  return inner(value);",
      "}",
    ].join("\n");

    const head = [
      "export function format<T>(value: T): string;",
      "export function format<T>(value: T, prefix: string): string;",
      "export function format(value: unknown, prefix = ''): string {",
      "  function inner(v: unknown) {",
      "    return String(v);",
      "  }",
      "  return prefix + inner(value);",
      "}",
    ].join("\n");

    const extraction = extractSymbolsFromSource("src/format.ts", head);
    expect(extraction.symbols).toHaveLength(2);
    expect(extraction.symbols[0]).toMatchObject({
      name: "format",
      kind: "function",
      isOverloaded: true,
      overloadCount: 3,
      startLine: 1,
      endLine: 8,
    });
    expect(extraction.symbols[1]).toMatchObject({
      name: "inner",
      kind: "function",
      parentName: "format",
    });

    const comparison = compareFileSymbols({
      filePath: "src/format.ts",
      previousFilePath: null,
      fileStatus: "modified",
      baseExtraction: extractSymbolsFromSource("src/format.ts", base),
      headExtraction: extraction,
    });
    expect(comparison.changes.find((c) => c.name === "format")).toMatchObject({
      status: "modified",
      diffMapping: "direct",
    });
    expect(comparison.unchangedCount).toBe(1); // inner is unchanged
  });

  it("ignores formatting-only and comment-only changes", () => {
    const base = [
      "export function compute(a: number, b: number): number {",
      "  return a + b;",
      "}",
    ].join("\n");

    const head = [
      "// Added doc comment",
      "export function compute(",
      "  a: number,",
      "  b: number,",
      "): number {",
      "  /* inline comment */",
      "  return a + b;",
      "}",
    ].join("\n");

    const patch = [
      "@@ -1,3 +1,8 @@",
      "-export function compute(a: number, b: number): number {",
      "+// Added doc comment",
      "+export function compute(",
      "+  a: number,",
      "+  b: number,",
      "+): number {",
      "+  /* inline comment */",
      "   return a + b;",
      " }",
    ].join("\n");

    const result = compareFileSymbols({
      filePath: "src/format-only.ts",
      previousFilePath: null,
      fileStatus: "modified",
      baseExtraction: extractSymbolsFromSource("src/format-only.ts", base),
      headExtraction: extractSymbolsFromSource("src/format-only.ts", head),
      patch,
    });

    expect(result.unchangedCount).toBe(1);
    expect(result.changes).toEqual([]);
  });

  it("reports nearby changes for untouched declarations adjacent to a diff", () => {
    const base = [
      "const VERSION = 1;",
      "export function adjacent() {",
      "  return VERSION;",
      "}",
    ].join("\n");

    const head = [
      "const VERSION = 2;",
      "export function adjacent() {",
      "  return VERSION;",
      "}",
    ].join("\n");

    const patch = [
      "@@ -1,3 +1,3 @@",
      "-const VERSION = 1;",
      "+const VERSION = 2;",
      " export function adjacent() {",
    ].join("\n");

    const result = compareFileSymbols({
      filePath: "src/nearby.ts",
      previousFilePath: null,
      fileStatus: "modified",
      baseExtraction: extractSymbolsFromSource("src/nearby.ts", base),
      headExtraction: extractSymbolsFromSource("src/nearby.ts", head),
      patch,
    });

    expect(result.unchangedCount).toBe(1);
    expect(result.changes).toEqual([]);
    expect(result.nearbySymbols).toEqual([
      expect.objectContaining({
        name: "adjacent",
        status: "unchanged",
        diffMapping: "nearby",
        nearbyLines: [1],
      }),
    ]);
  });

  it("handles renamed files, deleted files, and unsupported languages", () => {
    const report = analyzeSymbolChanges({
      files: [
        {
          path: "src/new-name.js",
          previousFilename: "src/old-name.js",
          status: "renamed",
          additions: 1,
          deletions: 1,
          changes: 2,
          patchAvailable: true,
          patchTruncated: false,
        },
        {
          path: "src/deleted.ts",
          status: "removed",
          additions: 0,
          deletions: 3,
          changes: 3,
          patchAvailable: true,
          patchTruncated: false,
        },
        {
          path: "README.md",
          status: "modified",
          additions: 1,
          deletions: 0,
          changes: 1,
          patchAvailable: true,
          patchTruncated: false,
        },
      ],
      patches: new Map([
        [
          "src/new-name.js",
          "@@ -1,3 +1,3 @@\n export function greet() {\n-  return 'hi';\n+  return 'hello';\n }",
        ],
        [
          "src/deleted.ts",
          "@@ -1,3 +0,0 @@\n-export function legacy() {\n-  return 0;\n-}",
        ],
      ]),
      snapshotFiles: [
        {
          path: "src/old-name.js",
          version: "base",
          content: "export function greet() {\n  return 'hi';\n}",
        },
        {
          path: "src/new-name.js",
          version: "head",
          content: "export function greet() {\n  return 'hello';\n}",
        },
        {
          path: "src/deleted.ts",
          version: "base",
          content: "export function legacy() {\n  return 0;\n}",
        },
      ],
      snapshotReport: makeSnapshotReport("complete"),
    });

    expect(report.status).toBe("complete");
    expect(report.filesAnalyzed).toBe(2);
    expect(report.filesSkipped).toBe(1);
    expect(report.summary).toEqual({
      added: 0,
      modified: 1,
      removed: 1,
      unchanged: 0,
    });
    expect(report.files[0]).toMatchObject({
      filePath: "src/new-name.js",
      previousFilePath: "src/old-name.js",
      status: "analyzed",
    });
    expect(report.files[1].changes[0]).toMatchObject({
      name: "legacy",
      status: "removed",
    });
    expect(report.files[2].status).toBe("unsupported-language");
  });

  it("reports uncertainty on malformed syntax, missing source content, and partial snapshots", () => {
    const malformed = extractSymbolsFromSource(
      "src/broken.ts",
      "export function ok() { return 1; }\nexport function broken( {",
    );
    expect(malformed.hasSyntaxErrors).toBe(true);
    expect(malformed.uncertainties).toContain("syntax-errors-detected");
    expect(malformed.symbols.some((s) => s.name === "ok")).toBe(true);

    const partialReport = analyzeSymbolChanges({
      files: [
        {
          path: "src/missing.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          changes: 2,
          patchAvailable: false,
          patchTruncated: false,
        },
      ],
      patches: new Map(),
      snapshotFiles: [],
      snapshotReport: makeSnapshotReport("partial", ["file-budget"]),
    });

    expect(partialReport.status).toBe("partial");
    expect(partialReport.uncertainties).toEqual(
      expect.arrayContaining([
        "snapshot-partial",
        "file-budget",
        "missing-base-source",
        "missing-head-source",
      ]),
    );
    expect(partialReport.files[0].status).toBe("unavailable");
  });
});
