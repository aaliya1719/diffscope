import { describe, expect, it } from "vitest";
import { parsePullRequestUrl } from "@/lib/github/parse-url";

describe("parsePullRequestUrl", () => {
  it("accepts a canonical public pull request URL", () => {
    expect(parsePullRequestUrl("https://github.com/owner/repo/pull/42")).toEqual({
      owner: "owner",
      repo: "repo",
      number: 42,
      url: "https://github.com/owner/repo/pull/42",
    });
  });

  it("accepts www URLs and strips query strings from the canonical URL", () => {
    expect(
      parsePullRequestUrl("https://www.github.com/team/project-name/pull/9?tab=files"),
    ).toMatchObject({
      owner: "team",
      repo: "project-name",
      number: 9,
      url: "https://github.com/team/project-name/pull/9",
    });
  });

  it.each([
    "http://github.com/owner/repo/pull/1",
    "https://github.com.evil.test/owner/repo/pull/1",
    "https://github.com/owner/repo/issues/1",
    "https://github.com/owner/repo/pull/0",
    `https://github.com/owner/repo/pull/${"9".repeat(40)}`,
    "https://github.com/../repo/pull/1",
    "https://github.com/owner/../pull/1",
    "https://user:pass@github.com/owner/repo/pull/1",
    "https://github.com:8443/owner/repo/pull/1",
    "https://github.com/owner/repo/pull/1/files",
  ])("rejects unsupported URL %s", (url) => {
    expect(parsePullRequestUrl(url)).toBeNull();
  });

  it("rejects non-string and excessively long inputs", () => {
    expect(parsePullRequestUrl(null)).toBeNull();
    expect(parsePullRequestUrl("x".repeat(2_001))).toBeNull();
  });
});
