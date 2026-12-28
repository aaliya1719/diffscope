import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SNAPSHOT_LIMITS,
  readSnapshotLimits,
} from "@/lib/github/snapshot-budget";
import {
  acquireRepositorySnapshot,
} from "@/lib/github/snapshot";
import type {
  PullRequestSnapshotInput,
  RepositoryCoordinates,
} from "@/lib/github/snapshot-types";

const baseRepository: RepositoryCoordinates = {
  owner: "octo",
  name: "repository",
  fullName: "octo/repository",
};
const forkRepository: RepositoryCoordinates = {
  owner: "contributor",
  name: "repository-fork",
  fullName: "contributor/repository-fork",
};
const baseSha = "1".repeat(40);
const headSha = "2".repeat(40);
const baseTreeSha = "3".repeat(40);
const headTreeSha = "4".repeat(40);

function snapshotInput(
  changedFiles: PullRequestSnapshotInput["changedFiles"],
  head: RepositoryCoordinates | null = forkRepository,
): PullRequestSnapshotInput {
  return {
    base: { repository: baseRepository, sha: baseSha },
    head: { repository: head, sha: headSha },
    changedFiles,
    changedFilesLimited: false,
  };
}

function treeEntry(
  path: string,
  sha: string,
  content: Uint8Array,
  mode = "100644",
  type = "blob",
) {
  return {
    path,
    mode,
    type,
    sha,
    size: content.byteLength,
  };
}

function blobResponse(content: Uint8Array): Response {
  return Response.json({
    content: Buffer.from(content).toString("base64"),
    encoding: "base64",
    size: content.byteLength,
  });
}

function installGitHubMock(options: {
  baseEntries?: unknown[];
  headEntries?: unknown[];
  baseTruncated?: boolean;
  headTruncated?: boolean;
  blobs?: Map<string, Uint8Array | Response>;
  onRequest?: (url: URL) => Response | undefined;
  responseDelayMs?: number;
  onRequestStart?: () => void;
  onRequestEnd?: () => void;
}) {
  const mockFetch = vi.fn(async (request: URL | RequestInfo) => {
    options.onRequestStart?.();
    try {
      if (options.responseDelayMs) {
        await new Promise((resolve) =>
          setTimeout(resolve, options.responseDelayMs),
        );
      }
      const url = new URL(String(request));
      const specialResponse = options.onRequest?.(url);
      if (specialResponse) return specialResponse;

      if (url.pathname.endsWith(`/git/commits/${baseSha}`)) {
        return Response.json({ tree: { sha: baseTreeSha } });
      }
      if (url.pathname.endsWith(`/git/commits/${headSha}`)) {
        return Response.json({ tree: { sha: headTreeSha } });
      }
      if (url.pathname.endsWith(`/git/trees/${baseTreeSha}`)) {
        return Response.json({
          truncated: options.baseTruncated ?? false,
          tree: options.baseEntries ?? [],
        });
      }
      if (url.pathname.endsWith(`/git/trees/${headTreeSha}`)) {
        return Response.json({
          truncated: options.headTruncated ?? false,
          tree: options.headEntries ?? [],
        });
      }
      const blobSha = url.pathname.split("/").at(-1) ?? "";
      const blob = options.blobs?.get(blobSha);
      if (blob instanceof Response) return blob;
      if (blob) return blobResponse(blob);
      return Response.json({ message: "Not Found" }, { status: 404 });
    } finally {
      options.onRequestEnd?.();
    }
  });
  vi.stubGlobal("fetch", mockFetch);
  return mockFetch;
}

function limits(
  overrides: Partial<typeof DEFAULT_SNAPSHOT_LIMITS> = {},
): typeof DEFAULT_SNAPSHOT_LIMITS {
  return { ...DEFAULT_SNAPSHOT_LIMITS, ...overrides };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("repository snapshot acquisition", () => {
  it("uses immutable SHAs and the fork repository for renamed, added, and deleted files", async () => {
    const texts = [
      "export const renamed = true;",
      "export const added = true;",
      "export const deleted = true;",
      "export const previous = true;",
    ].map((text) => Buffer.from(text));
    const shas = ["a".repeat(40), "b".repeat(40), "c".repeat(40), "d".repeat(40)];
    const mockFetch = installGitHubMock({
      baseEntries: [
        treeEntry("src/old.ts", shas[0], texts[0]),
        treeEntry("src/removed.ts", shas[2], texts[2]),
      ],
      headEntries: [
        treeEntry("src/new.ts", shas[1], texts[1]),
        treeEntry("src/added.ts", shas[3], texts[3]),
      ],
      blobs: new Map(shas.map((sha, index) => [sha, texts[index]])),
    });

    const result = await acquireRepositorySnapshot(
      snapshotInput([
        {
          filename: "src/new.ts",
          previousFilename: "src/old.ts",
          status: "renamed",
        },
        { filename: "src/added.ts", status: "added" },
        { filename: "src/removed.ts", status: "removed" },
      ]),
      limits(),
      Date.now(),
    );

    expect(result.report).toMatchObject({
      status: "complete",
      baseSha,
      headSha,
      baseRepository: "octo/repository",
      headRepository: "contributor/repository-fork",
      baseTreeStatus: "complete",
      headTreeStatus: "complete",
      changedPathsConsidered: 3,
      blobsFetched: 4,
    });
    expect(result.files.map(({ path, version }) => `${version}:${path}`).sort()).toEqual([
      "base:src/old.ts",
      "base:src/removed.ts",
      "head:src/added.ts",
      "head:src/new.ts",
    ]);
    const urls = mockFetch.mock.calls.map(([request]) => String(request));
    expect(urls.some((url) => url.includes("/repos/octo/repository/"))).toBe(
      true,
    );
    expect(
      urls.some((url) =>
        url.includes("/repos/contributor/repository-fork/"),
      ),
    ).toBe(true);
    expect(urls.some((url) => url.includes(baseSha))).toBe(true);
    expect(urls.some((url) => url.includes(headSha))).toBe(true);
  });

  it("preserves truncated-tree status instead of claiming completeness", async () => {
    installGitHubMock({
      baseTruncated: true,
      baseEntries: [],
      headEntries: [],
    });

    const result = await acquireRepositorySnapshot(
      snapshotInput([]),
      limits(),
      Date.now(),
    );

    expect(result.report.baseTreeStatus).toBe("partial");
    expect(result.report.status).toBe("partial");
    expect(result.report.reasons).toContain("tree-truncated");
  });

  it("reports a missing blob as partial snapshot data", async () => {
    const sha = "e".repeat(40);
    const content = Buffer.from("export const value = 1;");
    installGitHubMock({
      headEntries: [treeEntry("src/value.ts", sha, content)],
      blobs: new Map([
        [sha, Response.json({ message: "Not Found" }, { status: 404 })],
      ]),
    });

    const result = await acquireRepositorySnapshot(
      snapshotInput([{ filename: "src/value.ts", status: "added" }]),
      limits(),
      Date.now(),
    );

    expect(result.report.status).toBe("partial");
    expect(result.report.reasons).toContain("blob-unavailable");
    expect(result.files).toHaveLength(0);
  });

  it("skips binary, unsupported, symlink, submodule, and oversized files", async () => {
    const binarySha = "f".repeat(40);
    const oversizedSha = "a".repeat(40);
    const symlinkSha = "b".repeat(40);
    const submoduleSha = "c".repeat(40);
    const binary = Uint8Array.from([0x61, 0, 0x62]);
    const text = Buffer.from("x".repeat(20));
    const mockFetch = installGitHubMock({
      headEntries: [
        treeEntry("assets/image.png", "d".repeat(40), Buffer.from("PNG")),
        treeEntry("src/binary.ts", binarySha, binary),
        treeEntry("src/large.ts", oversizedSha, text),
        treeEntry("src/link.ts", symlinkSha, text, "120000"),
        treeEntry("src/vendor.ts", submoduleSha, text, "160000", "commit"),
      ],
      blobs: new Map([
        [binarySha, binary],
        [oversizedSha, text],
        [symlinkSha, text],
        [submoduleSha, text],
      ]),
    });

    const files = [
      "assets/image.png",
      "src/binary.ts",
      "src/large.ts",
      "src/link.ts",
      "src/vendor.ts",
    ].map((filename) => ({ filename, status: "added" }));
    const result = await acquireRepositorySnapshot(
      snapshotInput(files),
      limits({ maxFileBytes: 10 }),
      Date.now(),
    );
    const requestedBlobPaths = mockFetch.mock.calls
      .map(([request]) => new URL(String(request)).pathname)
      .filter((path) => path.includes("/git/blobs/"));

    expect(result.report.status).toBe("partial");
    expect(result.report.reasons).toEqual(
      expect.arrayContaining([
        "unsupported-file-type",
        "binary-or-invalid-blob-skipped",
        "file-size-limit",
        "symlink-skipped",
        "submodule-skipped",
      ]),
    );
    expect(requestedBlobPaths).toEqual([
      expect.stringContaining(`/git/blobs/${binarySha}`),
    ]);
  });

  it("reports rate-limit retry guidance and schedules no subsequent tree requests", async () => {
    const mockFetch = installGitHubMock({
      onRequest: (url) =>
        url.pathname.includes("/git/commits/")
          ? Response.json(
              { message: "API rate limit exceeded" },
              {
                status: 429,
                headers: { "Retry-After": "60" },
              },
            )
          : undefined,
    });

    const result = await acquireRepositorySnapshot(
      snapshotInput([]),
      limits(),
      Date.now(),
    );
    const requestedPaths = mockFetch.mock.calls.map(([request]) =>
      new URL(String(request)).pathname,
    );

    expect(result.report.reasons).toContain("rate-limited");
    expect(result.report.retryAt).toBeTruthy();
    expect(requestedPaths).toHaveLength(2);
    expect(requestedPaths.every((path) => path.includes("/git/commits/"))).toBe(
      true,
    );
  });

  it("stops when the request budget is exhausted", async () => {
    const mockFetch = installGitHubMock({});

    const result = await acquireRepositorySnapshot(
      snapshotInput([]),
      limits({ maxRequests: 1 }),
      Date.now(),
    );

    expect(result.report.requestsUsed).toBe(1);
    expect(result.report.reasons).toContain("request-budget");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("enforces the aggregate response-byte budget", async () => {
    installGitHubMock({});

    const result = await acquireRepositorySnapshot(
      snapshotInput([]),
      limits({ maxTotalBytes: 100 }),
      Date.now(),
    );

    expect(result.report.status).not.toBe("complete");
    expect(result.report.reasons).toContain("byte-budget");
    expect(result.report.bytesDownloaded).toBeLessThanOrEqual(100);
  });

  it("enforces the configured concurrency limit across tree and blob requests", async () => {
    let active = 0;
    let maximumActive = 0;
    const content = Buffer.from("export const value = 1;");
    const baseBlobSha = "5".repeat(40);
    const headBlobSha = "6".repeat(40);
    installGitHubMock({
      baseEntries: [
        treeEntry("src/value.ts", baseBlobSha, content),
      ],
      headEntries: [
        treeEntry("src/value.ts", headBlobSha, content),
      ],
      blobs: new Map<string, Uint8Array>([
        [baseBlobSha, content],
        [headBlobSha, content],
      ]),
      responseDelayMs: 2,
      onRequestStart: () => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
      },
      onRequestEnd: () => {
        active -= 1;
      },
    });

    await acquireRepositorySnapshot(
      snapshotInput([{ filename: "src/value.ts", status: "modified" }]),
      limits({ maxConcurrency: 1 }),
      Date.now(),
    );

    expect(maximumActive).toBe(1);
  });

  it("converts an upstream timeout into an unavailable partial snapshot", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_request: URL | RequestInfo, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal as AbortSignal;
            signal.addEventListener(
              "abort",
              () => reject(new DOMException("Timed out", "TimeoutError")),
              { once: true },
            );
          }),
      ),
    );

    const result = await acquireRepositorySnapshot(
      snapshotInput([], null),
      limits({ maxDurationMs: 25 }),
      Date.now(),
    );

    expect(result.report.status).toBe("unavailable");
    expect(result.report.reasons).toContain("timeout");
  });

  it("validates environment-configured limits against hard ceilings", () => {
    expect(
      readSnapshotLimits({
        DIFFSCOPE_SNAPSHOT_MAX_FILES: "12",
        DIFFSCOPE_SNAPSHOT_MAX_CONCURRENCY: "2",
      }),
    ).toMatchObject({ maxFiles: 12, maxConcurrency: 2 });
    expect(() =>
      readSnapshotLimits({ DIFFSCOPE_SNAPSHOT_MAX_FILES: "41" }),
    ).toThrow(/DIFFSCOPE_SNAPSHOT_MAX_FILES/);
  });

  it("decodes UTF-8 files larger than 1 KB when GitHub wraps Base64 every 60 characters", async () => {
    const largeUtf8Text = Array.from(
      { length: 40 },
      (_, idx) => `export const line${idx} = "héllo — こんにちは";`,
    ).join("\n");
    const rawBytes = Buffer.from(largeUtf8Text, "utf8");
    expect(rawBytes.byteLength).toBeGreaterThan(1024);

    const wrappedBase64 = `${rawBytes
      .toString("base64")
      .replace(/(.{60})/g, "$1\n")
      .trimEnd()}\n`;

    const baseBlobSha = "dddddddddddddddddddddddddddddddddddddddd";
    const headBlobSha = "ffffffffffffffffffffffffffffffffffffffff";
    installGitHubMock({
      baseEntries: [
        { path: "src/large.ts", mode: "100644", type: "blob", sha: baseBlobSha, size: rawBytes.byteLength },
      ],
      headEntries: [
        { path: "src/large.ts", mode: "100644", type: "blob", sha: headBlobSha, size: rawBytes.byteLength },
      ],
      blobs: new Map<string, Uint8Array | Response>([
        [
          baseBlobSha,
          Response.json({
            content: wrappedBase64,
            encoding: "base64",
            size: rawBytes.byteLength,
          }),
        ],
        [
          headBlobSha,
          Response.json({
            content: wrappedBase64,
            encoding: "base64",
            size: rawBytes.byteLength,
          }),
        ],
      ]),
    });

    const result = await acquireRepositorySnapshot(
      snapshotInput([{ filename: "src/large.ts", status: "modified" }]),
      limits(),
      Date.now(),
    );

    expect(result.report.reasons).toEqual([]);
    expect(result.report.status).toBe("complete");
    expect(result.report.blobsFetched).toBe(2);
    expect(result.report.reasons).not.toContain("binary-or-invalid-blob-skipped");
    expect(result.files).toHaveLength(2);
    expect(result.files[0]?.content).toBe(largeUtf8Text);
  });

  it("rejects malformed Base64 blob payloads", async () => {
    const malformedSha = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    installGitHubMock({
      baseEntries: [
        { path: "src/bad.ts", mode: "100644", type: "blob", sha: malformedSha, size: 12 },
      ],
      headEntries: [],
      blobs: new Map<string, Uint8Array | Response>([
        [
          malformedSha,
          Response.json({
            content: "not!valid@base64",
            encoding: "base64",
            size: 12,
          }),
        ],
      ]),
    });

    const result = await acquireRepositorySnapshot(
      snapshotInput([{ filename: "src/bad.ts", status: "removed" }], null),
      limits(),
      Date.now(),
    );

    expect(result.report.status).toBe("partial");
    expect(result.report.blobsFetched).toBe(0);
    expect(result.report.reasons).toContain("binary-or-invalid-blob-skipped");
  });

  it("prioritizes production source files ahead of test, config, and doc files when maxFiles is reached", async () => {
    const encoder = new TextEncoder();
    const files: Array<{ path: string; sha: string; text: string }> = [
      { path: "README.md", sha: "a".repeat(40), text: "# Readme" },
      { path: "src/a.test.ts", sha: "b".repeat(40), text: "it('a', () => {});" },
      { path: "tsconfig.json", sha: "c".repeat(40), text: "{}" },
      { path: "src/first.ts", sha: "d".repeat(40), text: "export const first = 1;" },
      { path: "src/second.tsx", sha: "e".repeat(40), text: "export const Second = () => null;" },
      { path: "src/b.test.ts", sha: "f".repeat(40), text: "it('b', () => {});" },
      { path: "src/third.js", sha: "1".repeat(40), text: "export const third = 3;" },
    ];

    const entries = files.map((f) =>
      treeEntry(f.path, f.sha, encoder.encode(f.text)),
    );
    const blobs = new Map<string, Uint8Array | Response>(
      files.map((f) => [f.sha, encoder.encode(f.text)]),
    );

    installGitHubMock({
      baseEntries: [],
      headEntries: entries,
      blobs,
    });

    const result = await acquireRepositorySnapshot(
      snapshotInput(
        files.map((f) => ({ filename: f.path, status: "added" })),
      ),
      limits({ maxFiles: 4 }),
      Date.now(),
    );

    expect(result.report.status).toBe("partial");
    expect(result.report.reasons).toContain("file-budget");
    expect(result.report.changedPathsConsidered).toBe(4);
    expect(result.files.map((f) => f.path)).toEqual([
      "src/first.ts",
      "src/second.tsx",
      "src/third.js",
      "src/a.test.ts",
    ]);
  });
});
