import "server-only";
import { DiffScopeError } from "@/lib/github/errors";
import type {
  ChangedFile,
  CommitSummary,
  PullRequestInput,
  PullRequestMetadata,
} from "@/lib/types";
import { redactSensitiveText } from "@/lib/sensitive-data";
import type {
  PullRequestSnapshotInput,
  RepositoryCoordinates,
} from "@/lib/github/snapshot-types";
import { SnapshotBudget, SnapshotBudgetError } from "@/lib/github/snapshot-budget";

const API_ROOT = "https://api.github.com";
const MAX_FILES = 300;
const MAX_GITHUB_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_PATCH_CHARS = 512_000;
const MAX_PATCH_PER_FILE = 40_000;
const MAX_METADATA_TEXT = 20_000;
const MAX_COMMIT_SUBJECT = 500;
const MAX_AUTHOR_TEXT = 200;
const MAX_BRANCH_TEXT = 500;
const MAX_FILE_PATH = 4_096;

type RawPullRequest = {
  html_url: string;
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  created_at: string;
  updated_at: string;
  additions: number;
  deletions: number;
  changed_files: number;
  commits: number;
  user: { login: string; avatar_url?: string } | null;
  base: { ref: string; sha: string; repo: RawRepository };
  head: { ref: string; sha: string; repo?: RawRepository | null };
};

type RawRepository = {
  private: boolean;
  full_name: string;
  name: string;
  owner: { login: string };
};

type RawFile = {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
};

type RawCommit = {
  sha: string;
  commit: { message: string; author?: { name?: string | null } | null };
  author?: { login?: string } | null;
};

type PullRequestData = {
  metadata: PullRequestMetadata;
  files: ChangedFile[];
  patches: Map<string, string>;
  commits: CommitSummary[];
  limitedFiles: boolean;
  limitedPatch: boolean;
  limitedCommits: boolean;
  limitedMetadata: boolean;
  snapshotInput: PullRequestSnapshotInput;
};

async function readResponseText(
  response: Response,
  maxBytes = MAX_GITHUB_RESPONSE_BYTES,
  onBytes?: (byteLength: number) => void,
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new DiffScopeError(
      "GITHUB_RESPONSE_INVALID",
      "GitHub returned an empty response.",
      502,
    );
  }

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      onBytes?.(value.byteLength);
      if (byteLength > maxBytes) {
        await reader.cancel().catch((error: unknown) => {
          console.warn("Could not cancel an oversized GitHub response:", error);
        });
        throw new DiffScopeError(
          "GITHUB_RESPONSE_TOO_LARGE",
          "GitHub returned too much data for DiffScope to process safely.",
          502,
        );
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof SnapshotBudgetError) {
      await reader.cancel().catch(() => undefined);
      throw error;
    }
    if (error instanceof DiffScopeError) throw error;
    throw new DiffScopeError(
      "GITHUB_UNAVAILABLE",
      "Could not read GitHub's response. Please try again.",
      502,
    );
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function isRateLimitResponse(
  response: Response,
  onBytes?: (byteLength: number) => void,
): Promise<boolean> {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (
    response.headers.get("x-ratelimit-remaining") === "0" ||
    response.headers.has("retry-after")
  ) {
    return true;
  }

  try {
    const body = await readResponseText(response, 16_384, onBytes);
    return /rate limit|abuse detection/i.test(body);
  } catch (error) {
    if (
      error instanceof DiffScopeError &&
      error.code === "GITHUB_RESPONSE_TOO_LARGE"
    ) {
      return false;
    }
    throw error;
  }
}

function rateLimitRetryAt(response: Response): string | undefined {
  const toIsoDate = (timestamp: number): string | undefined => {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  };
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const retryDate = Number.isFinite(seconds)
      ? Date.now() + Math.max(0, seconds) * 1_000
      : Date.parse(retryAfter);
    if (Number.isFinite(retryDate)) return toIsoDate(retryDate);
  }

  const reset = Number(response.headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0
    ? toIsoDate(reset * 1_000)
    : undefined;
}

function authorizationHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function githubJson<T>(
  url: string,
  budget?: SnapshotBudget,
  deadlineAt?: number,
): Promise<T> {
  let response: Response;
  const remainingAnalysisMs =
    deadlineAt === undefined ? undefined : deadlineAt - Date.now();
  if (remainingAnalysisMs !== undefined && remainingAnalysisMs <= 0) {
    throw new DiffScopeError(
      "GITHUB_UNAVAILABLE",
      "The analysis time limit was reached before GitHub responded.",
      504,
    );
  }
  const requestTimeout = Math.min(
    15_000,
    budget?.remainingMs() ?? remainingAnalysisMs ?? 15_000,
  );
  budget?.reserveRequest();
  try {
    response = await fetch(url, {
      headers: authorizationHeaders(),
      cache: "no-store",
      signal: AbortSignal.timeout(requestTimeout),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new DiffScopeError(
        "GITHUB_UNAVAILABLE",
        "GitHub took too long to respond. Please try again.",
        504,
      );
    }
    throw new DiffScopeError(
      "GITHUB_UNAVAILABLE",
      "Could not reach GitHub. Check your connection and try again.",
      502,
    );
  }

  if (!response.ok) {
    if (response.status === 404) {
      throw new DiffScopeError(
        "NOT_FOUND",
        "Pull request not found, or its repository is private or unavailable.",
        404,
      );
    }
    const accountResponseBytes = budget
      ? (byteLength: number) => budget.recordDownloadedBytes(byteLength)
      : undefined;
    if (await isRateLimitResponse(response, accountResponseBytes)) {
      throw new DiffScopeError(
        "RATE_LIMITED",
        "GitHub's API rate limit has been reached. Configure an optional GITHUB_TOKEN or retry after the limit resets.",
        429,
        rateLimitRetryAt(response),
      );
    }
    if (response.status === 401) {
      throw new DiffScopeError(
        "GITHUB_AUTH_FAILED",
        "GitHub rejected GITHUB_TOKEN. Check the token in .env.local.",
        401,
      );
    }
    if (response.status === 403) {
      throw new DiffScopeError(
        "GITHUB_AUTH_FAILED",
        "GitHub denied this request. Check token permissions or try again later.",
        403,
      );
    }
    throw new DiffScopeError(
      "GITHUB_UNAVAILABLE",
      `GitHub returned HTTP ${response.status}. Please retry in a moment.`,
      502,
    );
  }

  try {
    const accountResponseBytes = budget
      ? (byteLength: number) => budget.recordDownloadedBytes(byteLength)
      : undefined;
    return JSON.parse(
      await readResponseText(
        response,
        MAX_GITHUB_RESPONSE_BYTES,
        accountResponseBytes,
      ),
    ) as T;
  } catch (error) {
    if (error instanceof SnapshotBudgetError) throw error;
    if (error instanceof DiffScopeError) throw error;
    throw new DiffScopeError(
      "GITHUB_RESPONSE_INVALID",
      "GitHub returned data that DiffScope could not read.",
      502,
    );
  }
}

export function githubSnapshotJson<T>(
  pathname: string,
  budget: SnapshotBudget,
): Promise<T> {
  const url = new URL(pathname, API_ROOT);
  if (url.origin !== API_ROOT || !pathname.startsWith("/repos/")) {
    throw new DiffScopeError(
      "GITHUB_RESPONSE_INVALID",
      "Snapshot requests must target GitHub repository endpoints.",
      500,
    );
  }
  return githubJson<T>(url.toString(), budget);
}

function isRawPullRequest(value: unknown): value is RawPullRequest {
  if (!value || typeof value !== "object") return false;
  const raw = value as Partial<RawPullRequest>;
  return (
    typeof raw.html_url === "string" &&
    typeof raw.number === "number" &&
    Number.isSafeInteger(raw.number) &&
    raw.number > 0 &&
    typeof raw.title === "string" &&
    (typeof raw.body === "string" || raw.body === null) &&
    (raw.state === "open" || raw.state === "closed") &&
    typeof raw.draft === "boolean" &&
    typeof raw.merged === "boolean" &&
    typeof raw.additions === "number" &&
    Number.isSafeInteger(raw.additions) &&
    raw.additions >= 0 &&
    typeof raw.deletions === "number" &&
    Number.isSafeInteger(raw.deletions) &&
    raw.deletions >= 0 &&
    typeof raw.changed_files === "number" &&
    Number.isSafeInteger(raw.changed_files) &&
    raw.changed_files >= 0 &&
    typeof raw.commits === "number" &&
    Number.isSafeInteger(raw.commits) &&
    raw.commits >= 0 &&
    typeof raw.created_at === "string" &&
    typeof raw.updated_at === "string" &&
    (raw.user === null ||
      (typeof raw.user === "object" && typeof raw.user.login === "string")) &&
    !!raw.base &&
    typeof raw.base.ref === "string" &&
    isGitCommitSha(raw.base.sha) &&
    !!raw.base.repo &&
    isRawRepository(raw.base.repo) &&
    !!raw.head &&
    typeof raw.head.ref === "string" &&
    isGitCommitSha(raw.head.sha) &&
    (raw.head.repo === undefined ||
      raw.head.repo === null ||
      isRawRepository(raw.head.repo))
  );
}

function isGitCommitSha(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
}

function isRawRepository(value: unknown): value is RawRepository {
  if (!value || typeof value !== "object") return false;
  const repo = value as Partial<RawRepository>;
  const isRepositorySegment = (segment: unknown): segment is string =>
    typeof segment === "string" &&
    segment.length > 0 &&
    segment.length <= 100 &&
    segment !== "." &&
    segment !== ".." &&
    /^[A-Za-z0-9_.-]+$/.test(segment);
  return (
    typeof repo.private === "boolean" &&
    typeof repo.full_name === "string" &&
    !!repo.owner &&
    isRepositorySegment(repo.name) &&
    isRepositorySegment(repo.owner.login) &&
    repo.full_name.toLowerCase() === `${repo.owner.login}/${repo.name}`.toLowerCase()
  );
}

function repositoryCoordinates(raw: RawRepository): RepositoryCoordinates {
  return {
    owner: raw.owner.login,
    name: raw.name,
    fullName: raw.full_name,
  };
}

function toChangedFile(raw: RawFile): ChangedFile {
  return {
    path: redactSensitiveText(raw.filename)?.slice(0, MAX_FILE_PATH) ?? "",
    ...(raw.previous_filename
      ? {
          previousFilename:
            redactSensitiveText(raw.previous_filename)?.slice(0, MAX_FILE_PATH) ??
            "",
        }
      : {}),
    status: raw.status,
    additions: raw.additions,
    deletions: raw.deletions,
    changes: raw.changes,
    patchAvailable: typeof raw.patch === "string" && raw.patch.length > 0,
    patchTruncated: false,
  };
}

function toCommitSummary(raw: RawCommit): CommitSummary {
  return {
    sha: raw.sha.slice(0, 7),
    message:
      redactSensitiveText(raw.commit.message.split(/\r?\n/, 1)[0])?.slice(
        0,
        MAX_COMMIT_SUBJECT,
      ) ?? "",
    author:
      redactSensitiveText(
        raw.author?.login ?? raw.commit.author?.name ?? "Unknown author",
      )?.slice(0, MAX_AUTHOR_TEXT) ?? "Unknown author",
  };
}

function pagesFor(total: number): number {
  return Math.max(1, Math.min(3, Math.ceil(total / 100)));
}

export async function getPullRequestData(
  input: PullRequestInput,
  deadlineAt?: number,
): Promise<PullRequestData> {
  const base = `${API_ROOT}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.number}`;
  const rawPullRequest = await githubJson<unknown>(base, undefined, deadlineAt);
  if (!isRawPullRequest(rawPullRequest)) {
    throw new DiffScopeError(
      "PR_DATA_UNAVAILABLE",
      "GitHub returned incomplete pull request metadata.",
      502,
    );
  }
  if (
    rawPullRequest.base.repo.private ||
    rawPullRequest.head.repo?.private === true
  ) {
    throw new DiffScopeError(
      "PRIVATE_REPOSITORY",
      "DiffScope only analyzes public pull requests. Private repository data was not processed.",
      403,
    );
  }

  const filePageCount = pagesFor(rawPullRequest.changed_files);
  const commitPageCount = pagesFor(rawPullRequest.commits);
  const [rawFilePages, rawCommitPages] = await Promise.all([
    Promise.all(
      Array.from({ length: filePageCount }, (_, index) =>
        githubJson<unknown>(
          `${base}/files?per_page=100&page=${index + 1}`,
          undefined,
          deadlineAt,
        ),
      ),
    ),
    Promise.all(
      Array.from({ length: commitPageCount }, (_, index) =>
        githubJson<unknown>(
          `${base}/commits?per_page=100&page=${index + 1}`,
          undefined,
          deadlineAt,
        ),
      ),
    ),
  ]);

  const rawFiles = rawFilePages.flatMap((page) =>
    Array.isArray(page) ? page.filter(isRawFile) : [],
  );
  const limitedFiles =
    rawFiles.length < rawPullRequest.changed_files ||
    rawPullRequest.changed_files > MAX_FILES;
  const visibleFiles = rawFiles.slice(0, MAX_FILES);
  const files = visibleFiles.map(toChangedFile);
  const patches = new Map<string, string>();
  let remainingPatchChars = MAX_PATCH_CHARS;
  let limitedPatch = false;

  visibleFiles.forEach((raw, index) => {
    if (typeof raw.patch !== "string") return;
    const allowedLength = Math.min(MAX_PATCH_PER_FILE, remainingPatchChars);
    const patch = raw.patch.slice(0, allowedLength);
    const truncated = patch.length < raw.patch.length;
    if (truncated) {
      files[index].patchTruncated = true;
      limitedPatch = true;
    }
    remainingPatchChars -= patch.length;
    patches.set(files[index].path, patch);
  });

  const rawCommits = rawCommitPages.flatMap((page) =>
    Array.isArray(page) ? page.filter(isRawCommit) : [],
  );
  const limitedCommits =
    rawCommits.length < rawPullRequest.commits ||
    rawPullRequest.commits > 300;
  const commits = rawCommits.slice(0, 300).map(toCommitSummary);
  const body = redactSensitiveText(rawPullRequest.body);
  const title =
    redactSensitiveText(rawPullRequest.title)?.slice(0, MAX_METADATA_TEXT) ??
    "";
  const limitedMetadata =
    rawPullRequest.title.length > MAX_METADATA_TEXT ||
    (rawPullRequest.body?.length ?? 0) > MAX_METADATA_TEXT ||
    (rawPullRequest.user?.login.length ?? 0) > MAX_AUTHOR_TEXT ||
    (rawPullRequest.user?.avatar_url?.length ?? 0) > 2_048 ||
    rawPullRequest.base.ref.length > MAX_BRANCH_TEXT ||
    rawPullRequest.head.ref.length > MAX_BRANCH_TEXT ||
    rawCommits.some(
      (commit) =>
        commit.commit.message.split(/\r?\n/, 1)[0].length >
          MAX_COMMIT_SUBJECT ||
        (commit.commit.author?.name?.length ?? 0) > MAX_AUTHOR_TEXT ||
        (commit.author?.login?.length ?? 0) > MAX_AUTHOR_TEXT,
    );

  const metadata: PullRequestMetadata = {
    url: input.url,
    number: rawPullRequest.number,
    repository: `${input.owner}/${input.repo}`,
    title,
    body: body?.slice(0, MAX_METADATA_TEXT) ?? null,
    author:
      redactSensitiveText(
        rawPullRequest.user?.login ?? "Unknown author",
      )?.slice(0, MAX_AUTHOR_TEXT) ?? "Unknown author",
    authorAvatar:
      rawPullRequest.user?.avatar_url &&
      rawPullRequest.user.avatar_url.length <= 2_048
        ? rawPullRequest.user.avatar_url
        : null,
    state: rawPullRequest.state,
    draft: rawPullRequest.draft,
    merged: rawPullRequest.merged,
    baseBranch:
      redactSensitiveText(rawPullRequest.base.ref)?.slice(0, MAX_BRANCH_TEXT) ??
      "",
    headBranch:
      redactSensitiveText(rawPullRequest.head.ref)?.slice(0, MAX_BRANCH_TEXT) ??
      "",
    createdAt: rawPullRequest.created_at,
    updatedAt: rawPullRequest.updated_at,
    additions: rawPullRequest.additions,
    deletions: rawPullRequest.deletions,
    changedFiles: rawPullRequest.changed_files,
    commitCount: rawPullRequest.commits,
  };

  const snapshotInput: PullRequestSnapshotInput = {
    base: {
      repository: repositoryCoordinates(rawPullRequest.base.repo),
      sha: rawPullRequest.base.sha,
    },
    head: {
      repository: rawPullRequest.head.repo
        ? repositoryCoordinates(rawPullRequest.head.repo)
        : null,
      sha: rawPullRequest.head.sha,
    },
    changedFiles: visibleFiles.map((file) => ({
      filename: file.filename,
      ...(file.previous_filename
        ? { previousFilename: file.previous_filename }
        : {}),
      status: file.status,
    })),
    changedFilesLimited: limitedFiles,
  };

  return {
    metadata,
    files,
    patches,
    commits,
    limitedFiles,
    limitedPatch,
    limitedCommits,
    limitedMetadata,
    snapshotInput,
  };
}

function isRawFile(value: unknown): value is RawFile {
  if (!value || typeof value !== "object") return false;
  const raw = value as Partial<RawFile>;
  return (
    typeof raw.filename === "string" &&
    raw.filename.length > 0 &&
    raw.filename.length <= MAX_FILE_PATH &&
    (raw.previous_filename === undefined ||
      (typeof raw.previous_filename === "string" &&
        raw.previous_filename.length > 0 &&
        raw.previous_filename.length <= MAX_FILE_PATH)) &&
    typeof raw.status === "string" &&
    typeof raw.additions === "number" &&
    Number.isSafeInteger(raw.additions) &&
    raw.additions >= 0 &&
    typeof raw.deletions === "number" &&
    Number.isSafeInteger(raw.deletions) &&
    raw.deletions >= 0 &&
    typeof raw.changes === "number" &&
    Number.isSafeInteger(raw.changes) &&
    raw.changes >= 0
  );
}

function isRawCommit(value: unknown): value is RawCommit {
  if (!value || typeof value !== "object") return false;
  const raw = value as Partial<RawCommit>;
  return (
    typeof raw.sha === "string" &&
    !!raw.commit &&
    typeof raw.commit === "object" &&
    typeof raw.commit.message === "string"
  );
}
