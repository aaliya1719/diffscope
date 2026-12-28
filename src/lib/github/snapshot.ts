import { DiffScopeError } from "@/lib/github/errors";
import { githubSnapshotJson } from "@/lib/github/client";
import {
  SnapshotBudget,
  SnapshotBudgetError,
  type SnapshotLimits,
} from "@/lib/github/snapshot-budget";
import type {
  PullRequestSnapshotInput,
  SnapshotFileContent,
} from "@/lib/github/snapshot-types";
import type { RepositorySnapshotReport } from "@/lib/types";

type TreeEntry = {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
};

type TreeResult = {
  status: RepositorySnapshotReport["baseTreeStatus"];
  entries: Map<string, TreeEntry>;
};

type BlobCandidate = {
  path: string;
  version: "base" | "head";
  entry: TreeEntry;
};

class RequestSchedulingStopped extends Error {}

const MAX_GIT_SHA_LENGTH = 64;
const TEXT_EXTENSIONS = new Set([
  "bash",
  "c",
  "cc",
  "cjs",
  "cpp",
  "cs",
  "css",
  "go",
  "h",
  "hpp",
  "html",
  "java",
  "js",
  "json",
  "jsonc",
  "jsx",
  "kt",
  "less",
  "md",
  "mdx",
  "mjs",
  "php",
  "ps1",
  "py",
  "rb",
  "rs",
  "scss",
  "sh",
  "sql",
  "swift",
  "toml",
  "ts",
  "tsx",
  "vue",
  "xml",
  "yaml",
  "yml",
  "zsh",
]);
const TEXT_BASENAMES = new Set([
  "dockerfile",
  "justfile",
  "license",
  "makefile",
  "procfile",
]);

function isSha(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_GIT_SHA_LENGTH &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
  );
}

function isTreeEntry(value: unknown): value is TreeEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<TreeEntry>;
  return (
    typeof entry.path === "string" &&
    entry.path.length > 0 &&
    typeof entry.mode === "string" &&
    typeof entry.type === "string" &&
    isSha(entry.sha) &&
    (entry.size === undefined ||
      (Number.isSafeInteger(entry.size) && entry.size >= 0))
  );
}

function isCommitTreeResponse(
  value: unknown,
): value is { tree: { sha: string } } {
  return (
    !!value &&
    typeof value === "object" &&
    !!(value as { tree?: unknown }).tree &&
    typeof (value as { tree: { sha?: unknown } }).tree.sha === "string" &&
    isSha((value as { tree: { sha: unknown } }).tree.sha)
  );
}

function isTreeResponse(
  value: unknown,
): value is { truncated: boolean; tree: unknown[] } {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { truncated?: unknown }).truncated === "boolean" &&
    Array.isArray((value as { tree?: unknown }).tree)
  );
}

function repoPath(owner: string, name: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

function recordRequestFailure(
  error: unknown,
  reasons: Set<string>,
  stopRequests: () => void,
  setRetryAt: (retryAt: string | undefined) => void,
): void {
  if (error instanceof SnapshotBudgetError) {
    reasons.add(error.reason);
    stopRequests();
    return;
  }
  if (!(error instanceof DiffScopeError)) throw error;

  if (error.code === "RATE_LIMITED") {
    reasons.add("rate-limited");
    setRetryAt(error.retryAt);
    stopRequests();
  } else if (error.status === 504) {
    reasons.add("timeout");
    stopRequests();
  } else if (error.code === "GITHUB_RESPONSE_TOO_LARGE") {
    reasons.add("response-too-large");
  } else if (error.code === "NOT_FOUND") {
    reasons.add("repository-data-not-found");
  } else {
    reasons.add("github-request-failed");
  }
}

function eligibleTextPath(path: string): boolean {
  const basename = path.split("/").at(-1)?.toLowerCase() ?? "";
  if (
    basename.startsWith(".env") ||
    /(^|[._-])(secrets?|credentials?|private[-_]keys?)([._-]|$)/i.test(basename)
  ) {
    return false;
  }
  if (TEXT_BASENAMES.has(basename)) return true;
  const extension = basename.includes(".")
    ? basename.slice(basename.lastIndexOf(".") + 1)
    : "";
  return TEXT_EXTENSIONS.has(extension);
}

function reasonForIneligibleEntry(
  entry: TreeEntry,
  path: string,
  maxFileBytes: number,
): string | null {
  if (entry.type === "commit" || entry.mode === "160000") {
    return "submodule-skipped";
  }
  if (entry.mode === "120000") return "symlink-skipped";
  if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
    return "unsupported-tree-entry";
  }
  if (!eligibleTextPath(path)) return "unsupported-file-type";
  if (entry.size === undefined) return "file-size-unavailable";
  if (entry.size > maxFileBytes) return "file-size-limit";
  return null;
}

function isTestFilePath(filePath: string): boolean {
  return /(?:^|\/)(?:__tests__|__mocks__|tests?)\/|\.(?:test|spec)\.(?:[jt]sx?|mjs|cjs)$/i.test(
    filePath,
  );
}

function isSupportedSourcePath(filePath: string): boolean {
  return /\.(?:ts|tsx|js|jsx)$/i.test(filePath);
}

function isRelevantConfigPath(filePath: string): boolean {
  const basename = filePath.split("/").at(-1)?.toLowerCase() ?? "";
  return (
    basename === "package.json" ||
    basename === "tsconfig.json" ||
    basename === "jsconfig.json" ||
    /^tsconfig\.[^/]+\.json$/.test(basename) ||
    /^(?:next|vitest|vite|jest|eslint|tailwind|postcss)\.config\.[^/]+$/.test(
      basename,
    )
  );
}

function changedFilePriorityTier(filePath: string): number {
  if (isTestFilePath(filePath)) return 1;
  if (isSupportedSourcePath(filePath)) return 0;
  if (isRelevantConfigPath(filePath)) return 2;
  return 3;
}

function prioritizeChangedFiles(
  files: PullRequestSnapshotInput["changedFiles"],
): PullRequestSnapshotInput["changedFiles"] {
  return [...files].sort(
    (a, b) =>
      changedFilePriorityTier(a.filename) -
      changedFilePriorityTier(b.filename),
  );
}

function changedPathsForFile(file: PullRequestSnapshotInput["changedFiles"][number]): {
  basePath?: string;
  headPath?: string;
} {
  if (file.status === "added") return { headPath: file.filename };
  if (file.status === "removed" || file.status === "deleted") {
    return { basePath: file.filename };
  }
  if (file.status === "renamed" && file.previousFilename) {
    return { basePath: file.previousFilename, headPath: file.filename };
  }
  return { basePath: file.filename, headPath: file.filename };
}

function decodeTextBlob(
  value: unknown,
  expectedSize: number,
): string | null {
  if (!value || typeof value !== "object") return null;
  const blob = value as { content?: unknown; encoding?: unknown; size?: unknown };
  const base64Length = Math.ceil((expectedSize + 2) / 3) * 4;
  const maxWrappedLength = base64Length + Math.ceil(base64Length / 60) * 2 + 16;
  if (
    blob.encoding !== "base64" ||
    typeof blob.content !== "string" ||
    blob.content.length > maxWrappedLength ||
    blob.size !== expectedSize
  ) {
    return null;
  }

  const compact = blob.content.replace(/\s/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) {
    return null;
  }

  const bytes = Buffer.from(compact, "base64");
  if (
    bytes.byteLength !== expectedSize ||
    bytes.toString("base64").replace(/=+$/, "") !== compact.replace(/=+$/, "") ||
    bytes.includes(0)
  ) {
    return null;
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function mapConcurrent<T>(
  items: T[],
  concurrency: number,
  work: (item: T) => Promise<void>,
  shouldStop: () => boolean,
): Promise<void> {
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (nextIndex < items.length && !shouldStop()) {
        const item = items[nextIndex];
        nextIndex += 1;
        await work(item);
      }
    }),
  );
}

export function unavailableSnapshotReport(
  input: PullRequestSnapshotInput,
  reason: string,
): RepositorySnapshotReport {
  return {
    scope: "repository-tree-and-changed-file-blobs",
    status: "unavailable",
    baseSha: input.base.sha,
    headSha: input.head.sha,
    baseRepository: input.base.repository.fullName,
    headRepository: input.head.repository?.fullName ?? null,
    baseTreeStatus: "unavailable",
    headTreeStatus: "unavailable",
    changedPathsConsidered: 0,
    blobsFetched: 0,
    bytesDownloaded: 0,
    requestsUsed: 0,
    reasons: [reason],
  };
}

export type RepositorySnapshotResult = {
  report: RepositorySnapshotReport;
  files: SnapshotFileContent[];
  headTreePaths: string[];
};

export async function acquireRepositorySnapshot(
  input: PullRequestSnapshotInput,
  limits: SnapshotLimits,
  analysisStartedAt: number,
): Promise<RepositorySnapshotResult> {
  const budget = new SnapshotBudget(limits, analysisStartedAt);
  const reasons = new Set<string>();
  const files: SnapshotFileContent[] = [];
  let stopped = false;
  let retryAt: string | undefined;

  const stopRequests = () => {
    stopped = true;
  };
  const setRetryAt = (value: string | undefined) => {
    retryAt = value;
  };
  const requestJson = async <T>(pathname: string): Promise<T> => {
    if (stopped) {
      throw new RequestSchedulingStopped();
    }
    try {
      return await githubSnapshotJson<T>(pathname, budget);
    } catch (error) {
      recordRequestFailure(error, reasons, stopRequests, setRetryAt);
      throw error;
    }
  };

  const fetchTree = async (
    repository: NonNullable<PullRequestSnapshotInput["head"]["repository"]>,
    commitSha: string,
  ): Promise<TreeResult> => {
    try {
      const commit = await requestJson<unknown>(
        `${repoPath(repository.owner, repository.name)}/git/commits/${encodeURIComponent(commitSha)}`,
      );
      if (!isCommitTreeResponse(commit)) {
        reasons.add("commit-tree-unavailable");
        return { status: "unavailable", entries: new Map() };
      }
      const tree = await requestJson<unknown>(
        `${repoPath(repository.owner, repository.name)}/git/trees/${encodeURIComponent(commit.tree.sha)}?recursive=1`,
      );
      if (!isTreeResponse(tree)) {
        reasons.add("tree-response-invalid");
        return { status: "unavailable", entries: new Map() };
      }

      const entries = new Map<string, TreeEntry>();
      let invalidEntries = false;
      for (const entry of tree.tree) {
        if (!isTreeEntry(entry)) {
          invalidEntries = true;
          continue;
        }
        entries.set(entry.path, entry);
      }
      if (tree.truncated) reasons.add("tree-truncated");
      if (invalidEntries) reasons.add("tree-entry-invalid");
      return {
        status: tree.truncated || invalidEntries ? "partial" : "complete",
        entries,
      };
    } catch (error) {
      if (
        error instanceof RequestSchedulingStopped
      ) {
        return { status: "unavailable", entries: new Map() };
      }
      if (
        !(error instanceof DiffScopeError) &&
        !(error instanceof SnapshotBudgetError)
      ) {
        throw error;
      }
      return { status: "unavailable", entries: new Map() };
    }
  };

  let baseTree: TreeResult = { status: "unavailable", entries: new Map() };
  let headTree: TreeResult = { status: "unavailable", entries: new Map() };
  const treeTargets: Array<{
    repository: NonNullable<PullRequestSnapshotInput["head"]["repository"]>;
    sha: string;
    side: "base" | "head";
  }> = [
    {
      repository: input.base.repository,
      sha: input.base.sha,
      side: "base",
    },
  ];
  if (input.head.repository) {
    treeTargets.push({
      repository: input.head.repository,
      sha: input.head.sha,
      side: "head",
    });
  } else {
    reasons.add("head-repository-unavailable");
  }
  await mapConcurrent(
    treeTargets,
    limits.maxConcurrency,
    async (target) => {
      const result = await fetchTree(target.repository, target.sha);
      if (target.side === "base") baseTree = result;
      else headTree = result;
    },
    () => stopped,
  );

  let changedPathsConsidered = 0;
  const candidates: BlobCandidate[] = [];
  if (input.changedFilesLimited) reasons.add("changed-file-list-truncated");

  const prioritizedFiles = prioritizeChangedFiles(input.changedFiles);
  for (const file of prioritizedFiles) {
    if (!budget.considerFile()) {
      reasons.add("file-budget");
      break;
    }
    changedPathsConsidered += 1;
    const paths = changedPathsForFile(file);
    const sides = [
      paths.basePath
        ? {
            version: "base" as const,
            path: paths.basePath,
            tree: baseTree,
          }
        : null,
      paths.headPath
        ? {
            version: "head" as const,
            path: paths.headPath,
            tree: headTree,
          }
        : null,
    ].filter((item): item is NonNullable<typeof item> => item !== null);

    for (const side of sides) {
      const entry = side.tree.entries.get(side.path);
      const sideExpectedAbsent =
        (file.status === "added" && side.version === "base") ||
        ((file.status === "removed" || file.status === "deleted") &&
          side.version === "head");
      if (!entry) {
        if (!sideExpectedAbsent) reasons.add("changed-path-missing-from-tree");
        continue;
      }

      const reason = reasonForIneligibleEntry(
        entry,
        side.path,
        limits.maxFileBytes,
      );
      if (reason) {
        reasons.add(reason);
        continue;
      }
      candidates.push({ path: side.path, version: side.version, entry });
    }
  }

  await mapConcurrent(
    candidates,
    limits.maxConcurrency,
    async (candidate) => {
      if (stopped) return;
      try {
        const blob = await requestJson<unknown>(
          `${repoPath(
            candidate.version === "base"
              ? input.base.repository.owner
              : input.head.repository!.owner,
            candidate.version === "base"
              ? input.base.repository.name
              : input.head.repository!.name,
          )}/git/blobs/${encodeURIComponent(candidate.entry.sha)}`,
        );
        const content = decodeTextBlob(blob, candidate.entry.size!);
        if (content === null) {
          reasons.add("binary-or-invalid-blob-skipped");
          return;
        }
        files.push({
          path: candidate.path,
          version: candidate.version,
          content,
        });
      } catch (error) {
        if (
          error instanceof RequestSchedulingStopped
        ) {
          return;
        }
        if (
          !(error instanceof DiffScopeError) &&
          !(error instanceof SnapshotBudgetError)
        ) {
          throw error;
        }
        if (
          error instanceof DiffScopeError &&
          error.code === "NOT_FOUND"
        ) {
          reasons.add("blob-unavailable");
        }
      }
    },
    () => stopped,
  );

  const treeComplete =
    baseTree.status === "complete" && headTree.status === "complete";
  const allCandidatesFetched = files.length === candidates.length;
  const complete =
    treeComplete && allCandidatesFetched && reasons.size === 0;
  const unavailable =
    baseTree.status === "unavailable" &&
    headTree.status === "unavailable" &&
    files.length === 0;
  const report: RepositorySnapshotReport = {
    scope: "repository-tree-and-changed-file-blobs",
    status: complete ? "complete" : unavailable ? "unavailable" : "partial",
    baseSha: input.base.sha,
    headSha: input.head.sha,
    baseRepository: input.base.repository.fullName,
    headRepository: input.head.repository?.fullName ?? null,
    baseTreeStatus: baseTree.status,
    headTreeStatus: headTree.status,
    changedPathsConsidered,
    blobsFetched: files.length,
    bytesDownloaded: budget.bytesDownloaded,
    requestsUsed: budget.requestsUsed,
    reasons: [...reasons],
    ...(retryAt ? { retryAt } : {}),
  };
  return {
    report,
    files,
    headTreePaths: [...headTree.entries.keys()],
  };
}
