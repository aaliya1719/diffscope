import type { PullRequestInput } from "@/lib/types";

const PULL_REQUEST_PATH =
  /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)\/?$/;

export function parsePullRequestUrl(value: unknown): PullRequestInput | null {
  if (typeof value !== "string" || value.length > 2_000) return null;

  try {
    const url = new URL(value.trim());
    if (
      url.protocol !== "https:" ||
      !["github.com", "www.github.com"].includes(url.hostname.toLowerCase()) ||
      url.port ||
      url.username ||
      url.password
    ) {
      return null;
    }

    const match = PULL_REQUEST_PATH.exec(url.pathname);
    if (!match) return null;

    const [, owner, repo, number] = match;
    if (
      owner === "." ||
      owner === ".." ||
      repo === "." ||
      repo === ".." ||
      !/^[A-Za-z0-9-]+$/.test(owner) ||
      !/^[A-Za-z0-9_.-]+$/.test(repo)
    ) {
      return null;
    }

    const pullRequestNumber = Number(number);
    if (!Number.isSafeInteger(pullRequestNumber)) return null;

    return {
      owner,
      repo,
      number: pullRequestNumber,
      url: `https://github.com/${owner}/${repo}/pull/${number}`,
    };
  } catch {
    return null;
  }
}
