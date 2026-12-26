import { describe, expect, it } from "vitest";
import {
  getAddedLines,
  parsePatchLines,
} from "@/lib/analysis/parse-patch";

describe("getAddedLines", () => {
  it("maps added lines to new-file line numbers across context and deletions", () => {
    const patch = [
      "@@ -4,3 +4,5 @@",
      " context",
      "-removed line",
      "+first added",
      "+second added",
      " trailing context",
      "\\ No newline at end of file",
    ].join("\n");

    expect(getAddedLines(patch)).toEqual([
      { line: 5, text: "first added" },
      { line: 6, text: "second added" },
    ]);
  });

  it("supports multiple hunks and omitted patch data", () => {
    expect(
      getAddedLines("@@ -1 +1,2 @@\n+first\n@@ -8,0 +10 @@\n+second"),
    ).toEqual([
      { line: 1, text: "first" },
      { line: 10, text: "second" },
    ]);
    expect(getAddedLines(undefined)).toEqual([]);
  });

  it("tracks old and new coordinates for added, deleted, and context lines", () => {
    expect(
      parsePatchLines(
        [
          "@@ -10,3 +10,2 @@",
          " unchanged",
          "-removed",
          "+replacement",
        ].join("\n"),
      ),
    ).toEqual([
      { kind: "context", line: 10, text: "unchanged" },
      { kind: "deleted", line: 11, text: "removed" },
      { kind: "added", line: 11, text: "replacement" },
    ]);
  });

  it("ignores malformed and combined-diff hunks instead of inventing references", () => {
    expect(parsePatchLines("@@@ -1,2 -1,2 +1,2 @@@\n+ambiguous")).toEqual([]);
    expect(parsePatchLines("@@ invalid @@\n+ambiguous")).toEqual([]);
  });
});
