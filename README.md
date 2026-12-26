# DiffScope

DiffScope is a pull request intelligence and review assistant for public GitHub pull requests. It summarizes changes, runs explainable deterministic checks over available added lines, suggests focused tests, and produces a reviewer checklist.

> DiffScope assists human review; it does not prove that a change is safe or correct. It never checks out or executes submitted code.

> **Screenshot placeholder — Landing page:** Capture the URL-entry screen from the running app here.
>
> **Screenshot placeholder — Analysis report:** Capture a generated PR report from the running app here.

## Features

- Paste a public GitHub PR URL to fetch metadata, changed-file statistics, commit summaries, and available file patches through the GitHub REST API.
- Acquire an explicitly scoped repository snapshot using immutable base/head commit SHAs, including a fork's head repository, bounded tree metadata, and eligible small text blobs for changed paths.
- Explore an illustrative sample report without network access or GitHub credentials.
- Review deterministic signals for credential-shaped values, literal secret-like assignments, empty exception handlers, dynamic code execution, interpolated SQL, dynamic shell commands, disabled TLS verification, and broad GitHub Actions write permissions.
- Distinguish observed code patterns from potential risks; show severity and file/line references when available.
- Receive test suggestions based on changed file types and flagged patterns, documentation/validation prompts, and a checkable reviewer checklist.
- Copy a concise review summary or export the structured report as JSON.
- Keep GitHub credentials on the server; no LLM or third-party analysis service is used.
- Bound incoming API requests to 4 KB and each GitHub JSON response to 4 MB; cap patch analysis at 512,000 characters total, 40,000 characters per file, and 300 changed files/commits, and report when data is incomplete.
- Bound snapshot retrieval with configurable request, total-response-byte, changed-path, per-file, concurrency, and total-analysis-duration budgets. Truncated trees, missing blobs, skipped content, rate limits, and exhausted limits are explicitly reported; snapshot failure does not discard diff-based analysis.

## Requirements

- Node.js 20.9 or newer
- npm

## Local setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The sample report works without configuring an environment variable.

GitHub's unauthenticated API limit is sufficient for occasional use. To raise it, create a read-only GitHub token with access to public repository metadata and pull-request data, copy `.env.example` to `.env.local` (`Copy-Item .env.example .env.local` in Windows PowerShell), and set `GITHUB_TOKEN`. The token is read only by the server route and must not be prefixed with `NEXT_PUBLIC_`. Do not grant write permissions.

## Checks

```bash
npm test
npm run lint
npx tsc --noEmit
npm run build
```

## Architecture

```text
src/
  app/
    api/analyze/route.ts    Bounds and validates requests, then coordinates analysis
    page.tsx                App entry point
    layout.tsx              Metadata and global shell
  components/
    review-workspace.tsx    URL entry, progress/error states, report actions
    review-report.tsx       File-level findings, tests, checklist, limitations
    severity-badge.tsx     Severity presentation
  lib/
    analysis/
      analyze.ts            Deterministic rules and structured report
      parse-patch.ts        Added, deleted, context, and line-number parsing
    github/
      client.ts             Server-only GitHub REST integration
      errors.ts             Typed service errors
      parse-url.ts          Strict public GitHub PR URL validation
      snapshot.ts           Bounded tree and changed-file blob acquisition
      snapshot-budget.ts    Validated snapshot resource limits
      snapshot-types.ts     Internal immutable snapshot input types
    sensitive-data.ts       Shared detection and metadata redaction patterns
    demo.ts                 Local illustrative PR fixture
    types.ts                Shared report and API types
```

The browser submits a PR URL to `/api/analyze`. The route limits request bodies to 4 KB, validates the URL, and only requests `api.github.com`; it does not fetch arbitrary URLs, check out repositories, or execute code. Private base or head repositories are rejected even when a configured token can access them. GitHub responses are streamed with a 4 MB per-response limit; returned metadata and commit text are redacted for recognized secret patterns and bounded. Available patches are capped before deterministic analysis; raw patch text is not returned to the browser. After the diff report is generated, a separate bounded phase resolves the base and head commit trees and fetches only eligible changed-file text blobs by immutable blob SHA. Snapshot content remains server-side, is never logged or returned, and is not executed or sent to an external service.

Snapshot status describes only whether DiffScope obtained the bounded repository tree metadata and eligible changed-file blobs. It is not a full repository scan. Recursive Git Trees responses marked `truncated` are always reported as partial. Binary files, symlinks, submodules, unsupported extensions, likely secret/config files, and files above the individual size limit are skipped and reported.

Snapshot limits can be overridden in `.env.local` using the `DIFFSCOPE_SNAPSHOT_*` variables shown in `.env.example`. Defaults are 24 snapshot API requests, 16 MiB of snapshot response bodies, 8 changed paths, 128 KiB per file, 4 concurrent requests, and 30 seconds for the overall analysis. Hard ceilings are enforced: 100 requests, 32 MiB, 40 paths, 512 KiB per file, 4 concurrent requests, and 30 seconds. A rate-limit response stops scheduling further snapshot calls and includes retry guidance when GitHub provides it; there is no automatic retry.

## Analysis rules and interpretation

Most checks inspect added lines present in GitHub patches; the workflow check also inspects surrounding context lines included in the patch. A finding labeled **Pattern observed** means a configured syntax pattern was present; **Potential risk** means context is needed to decide whether the pattern is unsafe. Severity is triage guidance, not a vulnerability verdict. The rule set is intentionally small and may produce false positives or miss issues.

Test recommendations are based on changed paths and selected findings. DiffScope does not access repository test commands, run CI, infer actual test coverage, or claim that suggested tests exist.

## API

`POST /api/analyze`

Demo request:

```json
{ "mode": "demo" }
```

GitHub request:

```json
{
  "mode": "github",
  "url": "https://github.com/owner/repository/pull/123"
}
```

Successful responses contain the `ReviewReport` structure from `src/lib/types.ts`. Errors use `{ "error": { "code": "...", "message": "...", "retryAt": "..." } }` and an appropriate HTTP status, including invalid input, inaccessible PRs, GitHub rate limits, and upstream failures. Successful GitHub reports include `repositorySnapshot` with immutable SHAs, repository identities, tree completeness, resource usage, and explicit partial/unavailable reasons; it never contains blob contents.

## Tests

Vitest covers URL validation, added/deleted/context line mapping, heuristic severity and false-positive cases, request and GitHub response limits, private-PR rejection, metadata redaction, pagination caps, rate-limit variants, immutable base/head and fork snapshot retrieval, renames/additions/deletions, missing blobs, truncated trees, skipped binary/oversized/symlink/submodule content, request/time budgets, and mocked GitHub success/failure paths. No live GitHub credentials are required for the test suite.

## Deployment

Deploy as a standard Next.js Node application (for example, Vercel):

1. Import the repository into your deployment provider.
2. Add `GITHUB_TOKEN` as a server-side environment variable if higher GitHub API limits are needed.
3. Optionally set the `DIFFSCOPE_SNAPSHOT_*` variables to lower snapshot resource limits; values above documented hard ceilings are rejected and snapshot data is marked unavailable while diff-based analysis remains available.
4. Build with `npm run build` and serve with `npm start`, or use the provider's Next.js preset.
5. Use a read-only token, rotate it through your provider's secret manager, and never expose it as a public build variable.

The app requires outbound HTTPS access to `api.github.com` for live PR analysis. Demo mode remains usable without outbound GitHub access.

## Limitations and operational notes

- Only public pull requests are supported; private repository authorization is not part of this version.
- Anonymous GitHub API rate limits apply unless an optional token is configured.
- GitHub may omit patches for binary files, very large changes, or otherwise unavailable diffs. DiffScope reports partial data and caps the analysis size.
- File and commit lists are capped at 300 entries; upstream JSON responses are capped at 4 MB each. Reports explicitly mark truncated lists, metadata, and patches where detected.
- Snapshot acquisition is limited to changed paths and eligible small text files; it does not enumerate or retrieve an entire repository, and truncated Git Trees responses remain partial.
- Reports are not persisted. Data is fetched for the request and returned to the user's browser; the project has no analytics or database integration.
- The endpoint has no application-level rate limiter. Add one at the deployment edge before offering it as a public multi-user service.
- This is a deterministic review assistant, not a static analyzer, secret verifier, test runner, or substitute for a maintainer's review.
