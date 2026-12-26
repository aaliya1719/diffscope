import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/analyze/route";

function request(body: string): Request {
  return new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

const rawPullRequest = {
  html_url: "https://github.com/acme/shop/pull/7",
  number: 7,
  title: "Harden order lookup",
  body: "Review the order query.",
  state: "open",
  draft: false,
  merged: false,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-02T00:00:00Z",
  additions: 1,
  deletions: 0,
  changed_files: 1,
  commits: 1,
  user: { login: "dev", avatar_url: "https://avatars.githubusercontent.com/u/1" },
  base: {
    ref: "main",
    sha: "a".repeat(40),
    repo: {
      private: false,
      full_name: "acme/shop",
      name: "shop",
      owner: { login: "acme" },
    },
  },
  head: {
    ref: "feature/query",
    sha: "b".repeat(40),
    repo: {
      private: false,
      full_name: "acme/shop",
      name: "shop",
      owner: { login: "acme" },
    },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("POST /api/analyze", () => {
  it("returns the offline sample report without calling GitHub", async () => {
    const response = await POST(request(JSON.stringify({ mode: "demo" })));
    const report = await response.json();

    expect(response.status).toBe(200);
    expect(report.source).toBe("demo");
    expect(report.pullRequest.repository).toBe("harbor-labs/streamline");
    expect(report.findings.length).toBeGreaterThan(0);
  });

  it("rejects malformed and non-PR requests", async () => {
    const malformed = await POST(request("{"));
    const invalid = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://example.com/acme/shop/pull/7",
        }),
      ),
    );

    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error.code).toBe("INVALID_JSON");
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe("INVALID_GITHUB_URL");
  });

  it("rejects oversized request bodies before contacting GitHub", async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(JSON.stringify({ mode: "demo", extra: "x".repeat(4_100) })),
    );

    expect(response.status).toBe(413);
    expect((await response.json()).error.code).toBe("REQUEST_TOO_LARGE");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("fetches PR metadata, patches, and commits, then returns a structured report", async () => {
    const mockFetch = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.endsWith("/pulls/7")) return Response.json(rawPullRequest);
      if (url.includes("/pulls/7/files")) {
        return Response.json([
          {
            filename: "src/api/orders.ts",
            previous_filename: "src/api/legacy-orders.ts",
            status: "renamed",
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: "@@ -1 +1,2 @@\n+const sql = `SELECT * FROM orders WHERE id = '${orderId}'`;",
          },
        ]);
      }
      if (url.includes("/pulls/7/commits")) {
        return Response.json([
          {
            sha: "1234567890abcdef",
            commit: {
              message: "Harden order lookup",
              author: { name: "Dev" },
            },
            author: { login: "dev" },
          },
        ]);
      }
      return Response.json({ message: "unexpected request" }, { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );
    const report = await response.json();

    expect(response.status).toBe(200);
    expect(report.source).toBe("github");
    expect(report.pullRequest.repository).toBe("acme/shop");
    expect(report.files[0].previousFilename).toBe(
      "src/api/legacy-orders.ts",
    );
    expect(report.commits[0].message).toBe("Harden order lookup");
    expect(report.findings[0]).toMatchObject({
      ruleId: "sql-string-interpolation",
      filePath: "src/api/orders.ts",
      line: 1,
    });
    expect(report.repositorySnapshot).toMatchObject({
      status: "unavailable",
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      baseRepository: "acme/shop",
      headRepository: "acme/shop",
    });
    expect(mockFetch).toHaveBeenCalledTimes(5);
  });

  it("paginates file and commit lists, then reports when their caps are reached", async () => {
    const mockFetch = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.endsWith("/pulls/7")) {
        return Response.json({
          ...rawPullRequest,
          additions: 777,
          deletions: 88,
          changed_files: 301,
          commits: 301,
        });
      }
      const page = Number(new URL(url).searchParams.get("page"));
      if (url.includes("/pulls/7/files")) {
        return Response.json(
          Array.from({ length: 100 }, (_, index) => ({
            filename: `src/file-${page}-${index}.ts`,
            status: "modified",
            additions: 1,
            deletions: 0,
            changes: 1,
          })),
        );
      }
      if (url.includes("/pulls/7/commits")) {
        return Response.json(
          Array.from({ length: 100 }, (_, index) => ({
            sha: `${page}${String(index).padStart(39, "0")}`,
            commit: {
              message: `Change ${page}-${index}`,
              author: { name: "Dev" },
            },
            author: { login: "dev" },
          })),
        );
      }
      return Response.json({ message: "unexpected request" }, { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );
    const report = await response.json();

    expect(response.status).toBe(200);
    expect(report.files).toHaveLength(300);
    expect(report.commits).toHaveLength(300);
    expect(report.changeSummary).toContain("+777 / −88 lines");
    expect(report.readiness.status).toBe("limited-data");
    expect(report.limitations.join(" ")).toContain("capped at 300 files");
    expect(report.limitations.join(" ")).toContain("Commit details were capped");
    expect(mockFetch).toHaveBeenCalledTimes(9);
  });

  it("rejects private repositories before fetching their files or commits", async () => {
    const mockFetch = vi.fn(async () =>
      Response.json({
        ...rawPullRequest,
        base: {
          ...rawPullRequest.base,
          repo: { ...rawPullRequest.base.repo, private: true },
        },
      }),
    );
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );

    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("PRIVATE_REPOSITORY");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("preserves the diff report when snapshot retrieval is rate limited", async () => {
    const mockFetch = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.endsWith("/pulls/7")) return Response.json(rawPullRequest);
      if (url.includes("/pulls/7/files")) {
        return Response.json([
          {
            filename: "src/api/orders.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: "@@ -1 +1,2 @@\n+const sql = `SELECT * FROM orders WHERE id = '${orderId}'`;",
          },
        ]);
      }
      if (url.includes("/pulls/7/commits")) {
        return Response.json([
          {
            sha: "1234567890abcdef",
            commit: { message: "Update orders", author: { name: "Dev" } },
            author: { login: "dev" },
          },
        ]);
      }
      if (url.includes("/git/commits/")) {
        return Response.json(
          { message: "API rate limit exceeded" },
          { status: 429, headers: { "Retry-After": "60" } },
        );
      }
      return Response.json({ message: "unexpected request" }, { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );
    const report = await response.json();

    expect(response.status).toBe(200);
    expect(report.findings).toHaveLength(1);
    expect(report.repositorySnapshot.status).toBe("unavailable");
    expect(report.repositorySnapshot.reasons).toContain("rate-limited");
    expect(report.repositorySnapshot.retryAt).toBeTruthy();
    expect(report.limitations.join(" ")).toContain(
      "deterministic findings are based on the pull request diff only",
    );
  });

  it("acquires a fork head snapshot at the immutable PR commit SHAs", async () => {
    const forkedPr = {
      ...rawPullRequest,
      head: {
        ...rawPullRequest.head,
        repo: {
          private: false,
          full_name: "contributor/shop-fork",
          name: "shop-fork",
          owner: { login: "contributor" },
        },
      },
    };
    const content = Buffer.from("export const created = true;");
    const blobSha = "c".repeat(40);
    const baseTreeSha = "d".repeat(40);
    const headTreeSha = "e".repeat(40);
    const mockFetch = vi.fn(async (input: URL | RequestInfo) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/pulls/7")) return Response.json(forkedPr);
      if (url.pathname.endsWith("/pulls/7/files")) {
        return Response.json([
          {
            filename: "src/created.ts",
            status: "added",
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: "@@ -0,0 +1 @@\n+export const created = true;",
          },
        ]);
      }
      if (url.pathname.endsWith("/pulls/7/commits")) {
        return Response.json([
          {
            sha: "1234567890abcdef",
            commit: { message: "Create module" },
          },
        ]);
      }
      if (url.pathname.includes("/git/commits/")) {
        return Response.json({
          tree: {
            sha: url.pathname.includes("/repos/acme/shop/")
              ? baseTreeSha
              : headTreeSha,
          },
        });
      }
      if (url.pathname.endsWith(`/git/trees/${baseTreeSha}`)) {
        return Response.json({ truncated: false, tree: [] });
      }
      if (url.pathname.endsWith(`/git/trees/${headTreeSha}`)) {
        return Response.json({
          truncated: false,
          tree: [
            {
              path: "src/created.ts",
              mode: "100644",
              type: "blob",
              sha: blobSha,
              size: content.byteLength,
            },
          ],
        });
      }
      if (url.pathname.endsWith(`/git/blobs/${blobSha}`)) {
        return Response.json({
          content: content.toString("base64"),
          encoding: "base64",
          size: content.byteLength,
        });
      }
      return Response.json({ message: "unexpected request" }, { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );
    const report = await response.json();
    const requestedUrls = mockFetch.mock.calls.map(([input]) =>
      String(input),
    );

    expect(response.status).toBe(200);
    expect(report.repositorySnapshot).toMatchObject({
      status: "complete",
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      baseRepository: "acme/shop",
      headRepository: "contributor/shop-fork",
      blobsFetched: 1,
    });
    expect(
      requestedUrls.some((url) =>
        url.includes("/repos/contributor/shop-fork/git/commits/"),
      ),
    ).toBe(true);
    expect(
      requestedUrls.some((url) =>
        url.includes("/repos/contributor/shop-fork/git/blobs/"),
      ),
    ).toBe(true);
  });

  it("rejects private PR head repositories even when the base is public", async () => {
    const mockFetch = vi.fn(async () =>
      Response.json({
        ...rawPullRequest,
        head: {
          ...rawPullRequest.head,
          repo: { ...rawPullRequest.head.repo, private: true },
        },
      }),
    );
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );

    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("PRIVATE_REPOSITORY");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("redacts secret-shaped strings from PR and commit metadata", async () => {
    const secret = `ghp_${"A".repeat(36)}`;
    const mockFetch = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.endsWith("/pulls/7")) {
        return Response.json({
          ...rawPullRequest,
          title: `Investigate ${secret}`,
          body: `api_key = "super-secret-value" AWS_SECRET_ACCESS_KEY=raw-secret-data and ${secret}\n-----BEGIN PRIVATE KEY-----\nprivate-key-bytes`,
        });
      }
      if (url.includes("/pulls/7/files")) {
        return Response.json([
          {
            filename: "src/api/orders.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: "@@ -1 +1,2 @@\n+const orderId = input.id;",
          },
        ]);
      }
      if (url.includes("/pulls/7/commits")) {
        return Response.json([
          {
            sha: "1234567890abcdef",
            commit: {
              message: `Fix ${secret}`,
              author: { name: "Dev" },
            },
            author: { login: "dev" },
          },
        ]);
      }
      return Response.json({ message: "unexpected request" }, { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );
    const report = await response.json();
    const serializedReport = JSON.stringify(report);

    expect(response.status).toBe(200);
    expect(serializedReport).not.toContain(secret);
    expect(serializedReport).not.toContain("super-secret-value");
    expect(serializedReport).not.toContain("raw-secret-data");
    expect(serializedReport).not.toContain("private-key-bytes");
    expect(report.pullRequest.title).toContain("[REDACTED CREDENTIAL]");
    expect(report.commits[0].message).toContain("[REDACTED CREDENTIAL]");
  });

  it("rejects oversized GitHub responses without parsing or returning them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            ...rawPullRequest,
            body: "x".repeat(4 * 1024 * 1024),
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );

    expect(response.status).toBe(502);
    expect((await response.json()).error.code).toBe(
      "GITHUB_RESPONSE_TOO_LARGE",
    );
  });

  it.each([
    [
      "429 responses",
      Response.json({ message: "secondary rate limit" }, { status: 429 }),
    ],
    [
      "secondary rate-limit responses without headers",
      Response.json({ message: "You have exceeded a secondary rate limit." }, {
        status: 403,
      }),
    ],
    [
      "primary rate-limit responses",
      Response.json(
        { message: "API rate limit exceeded" },
        { status: 403, headers: { "x-ratelimit-remaining": "0" } },
      ),
    ],
  ])("translates GitHub %s into an actionable API error", async (_label, result) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => result),
    );

    const response = await POST(
      request(
        JSON.stringify({
          mode: "github",
          url: "https://github.com/acme/shop/pull/7",
        }),
      ),
    );

    expect(response.status).toBe(429);
    expect((await response.json()).error.code).toBe("RATE_LIMITED");
  });
});
