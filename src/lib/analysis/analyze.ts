import { getAddedLines, parsePatchLines } from "@/lib/analysis/parse-patch";
import {
  findSensitiveAssignment,
  hasCredentialShape,
} from "@/lib/sensitive-data";
import type {
  ChangedFile,
  CommitSummary,
  Confidence,
  Finding,
  PullRequestMetadata,
  ReviewReport,
  Severity,
  TestSuggestion,
} from "@/lib/types";

export type AnalysisInput = {
  source: ReviewReport["source"];
  pullRequest: PullRequestMetadata;
  files: ChangedFile[];
  patches: Map<string, string>;
  commits: CommitSummary[];
  limitedFiles?: boolean;
  limitedPatch?: boolean;
  limitedCommits?: boolean;
  limitedMetadata?: boolean;
};

type RuleFinding = Omit<Finding, "id">;

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|rb|php|cs|cpp?|h|sql)$/i;
const TEST_FILE =
  /(?:^|[/_.-])(?:tests?|specs?)(?:[/_.-]|$)|(?:^|[/_.-])(?:test|spec)\.[^.]+$/i;
const DOC_FILE = /(?:^|\/)(?:readme|contributing|changelog|docs?)(?:\/|\.|$)/i;
const CONFIG_FILE =
  /(?:^|\/)(?:\.github\/workflows\/|[^/]*config|[^/]*\.ya?ml$|[^/]*\.toml$|[^/]*\.ini$|\.env)/i;

function isPlaceholder(value: string): boolean {
  return /^(?:example|sample|changeme|change-me|replace[-_ ]?me|your[-_ ]|test[-_ ]|dummy|placeholder|<|\$\{|process\.env)/i.test(
    value.trim(),
  );
}

function pushFinding(
  findings: RuleFinding[],
  filePath: string,
  line: number,
  ruleId: string,
  title: string,
  description: string,
  severity: Severity,
  confidence: Confidence,
  recommendation: string,
): void {
  findings.push({
    ruleId,
    title,
    description,
    severity,
    confidence,
    filePath,
    line,
    recommendation,
  });
}

function analyzeFile(file: ChangedFile, patch: string | undefined): RuleFinding[] {
  const findings: RuleFinding[] = [];
  const addedLines = getAddedLines(patch);
  const credentialLines = new Set<number>();

  for (const added of addedLines) {
    if (hasCredentialShape(added.text)) {
      credentialLines.add(added.line);
      pushFinding(
        findings,
        file.path,
        added.line,
        "credential-pattern",
        "Credential-shaped value added",
        "An added line matches a recognizable credential or private-key format. The value is deliberately not repeated here; confirm it is a non-secret fixture or remove and rotate it.",
        "high",
        "observed",
        "Remove the value from the change, rotate it if it was real, and load secrets from a protected environment or secret manager.",
      );
      continue;
    }

    const secretValue = findSensitiveAssignment(added.text);
    if (secretValue && !isPlaceholder(secretValue)) {
      credentialLines.add(added.line);
      pushFinding(
        findings,
        file.path,
        added.line,
        "literal-secret-assignment",
        "Sensitive-looking value is hardcoded",
        "A secret-, password-, or token-like setting is assigned a literal string. This heuristic cannot determine whether the value is real.",
        "medium",
        "potential",
        "Verify the value is not sensitive; prefer an environment variable or secret manager and keep only a clearly safe placeholder in source.",
      );
    }
  }

  addedLines.forEach((added, index) => {
    const line = added.text;
    if (credentialLines.has(added.line)) return;

    if (/^\s*(?:}\s*)?catch\s*(?:\([^)]*\))?\s*\{\s*\}\s*$/.test(line)) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "empty-catch",
        "Exception is silently swallowed",
        "The added catch block has an empty body, so the failure can disappear without a visible response or diagnostic.",
        "medium",
        "observed",
        "Handle the expected failure explicitly, propagate it, or log useful context without exposing sensitive data.",
      );
    } else if (
      /^\s*(?:}\s*)?catch\s*(?:\([^)]*\))?\s*\{\s*$/.test(line) &&
      addedLines[index + 1]?.text.trim() === "}" &&
      addedLines[index + 1].line === added.line + 1
    ) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "empty-catch",
        "Exception is silently swallowed",
        "The added catch block appears to have no handling between its opening and closing lines.",
        "medium",
        "potential",
        "Handle the expected failure explicitly, propagate it, or log useful context without exposing sensitive data.",
      );
    }

    if (
      /^\s*except(?:\s+[^:]+)?\s*:\s*pass(?:\s*#.*)?\s*$/.test(line) ||
      (/^\s*except(?:\s+[^:]+)?\s*:\s*(?:#.*)?$/.test(line) &&
        /^\s*pass(?:\s*#.*)?\s*$/.test(addedLines[index + 1]?.text ?? "") &&
        addedLines[index + 1].line === added.line + 1)
    ) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "empty-except",
        "Exception is silently swallowed",
        "The added Python exception handler appears to do nothing, which can hide a failed operation.",
        "medium",
        "observed",
        "Handle the expected failure or re-raise it after adding useful context.",
      );
    }

    if (/\beval\s*\(|\bnew\s+Function\s*\(/i.test(line)) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "dynamic-code-execution",
        "Dynamic code execution added",
        "This line evaluates code assembled at runtime. If any part can be influenced by untrusted input, behavior may be unsafe.",
        "medium",
        "potential",
        "Prefer explicit parsing or dispatch over evaluating code strings; validate the data at the trust boundary.",
      );
    }

    if (
      /\b(?:child_process\.)?(?:exec|execSync)\s*\(/.test(line) &&
      /\$\{|(?:req|request|params|input|user|query|body)\b/i.test(line)
    ) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "dynamic-shell-command",
        "Shell command may include variable input",
        "A command-execution call and a variable-like value appear on the same added line. The source and sanitization of that value need review.",
        "medium",
        "potential",
        "Avoid shell-string interpolation; pass a fixed executable and validated arguments using a non-shell API.",
      );
    }

    if (
      /\b(?:select|update|delete|insert)\b/i.test(line) &&
      (/\$\{[^}]+\}/.test(line) || /["'`]\s*\+\s*(?:req|request|params|input|user|query|body)\b/i.test(line))
    ) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "sql-string-interpolation",
        "SQL statement is assembled with interpolation",
        "The added line combines a SQL verb with string interpolation or concatenation. Review whether values are bound as parameters.",
        "medium",
        "potential",
        "Use parameterized queries and confirm that table or column identifiers are separately allow-listed.",
      );
    }

    if (
      /(?:NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0|rejectUnauthorized\s*:\s*false|ssl_verify\s*[:=]\s*false|verify\s*=\s*False)/i.test(
        line,
      )
    ) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "tls-verification-disabled",
        "TLS certificate verification appears disabled",
        "The added configuration disables a certificate-verification check, which can weaken connection security.",
        "high",
        "observed",
        "Keep TLS verification enabled and fix the certificate or trust-store configuration instead.",
      );
    }

    if (/^\s*permissions\s*:\s*write-all\s*$/i.test(line)) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "workflow-write-all",
        "Workflow requests broad write permissions",
        "This workflow setting grants write permissions broadly rather than limiting permissions to the required scopes.",
        "high",
        "observed",
        "Set the minimum permissions required at the job or workflow level and review what can trigger this workflow.",
      );
    }

    if (/^\s*(?:debug|verbose)\s*[:=]\s*true\b/i.test(line)) {
      pushFinding(
        findings,
        file.path,
        added.line,
        "debug-mode-enabled",
        "Debug or verbose mode is enabled",
        "The added setting enables debug-style output. Confirm it is intended for the target environment and does not expose sensitive data.",
        "low",
        "potential",
        "Check production defaults and ensure logs redact tokens, personal data, and request payloads.",
      );
    }
  });

  if (file.path.toLowerCase().startsWith(".github/workflows/")) {
    const workflowLines = parsePatchLines(patch).filter(
      (entry) => entry.kind !== "deleted",
    );
    const changedRiskLine = addedLines.find(({ text }) =>
      /pull_request_target|github\.event\.pull_request\.head\.sha|actions\/checkout@/i.test(
        text,
      ),
    );
    const workflowText = workflowLines.map((entry) => entry.text).join("\n");
    if (
      changedRiskLine &&
      /pull_request_target/i.test(workflowText) &&
      /actions\/checkout@/i.test(workflowText) &&
      /github\.event\.pull_request\.head\.sha/i.test(workflowText)
    ) {
      pushFinding(
        findings,
        file.path,
        changedRiskLine.line,
        "untrusted-pr-workflow-checkout",
        "Privileged workflow may check out pull request code",
        "The available workflow patch appears to combine pull_request_target with checkout of a pull request head. Review whether untrusted code runs with privileged context.",
        "high",
        "potential",
        "Separate privileged metadata work from untrusted code execution; use a least-privilege pull_request workflow where possible.",
      );
    }
  }

  return findings;
}

function isTestFile(path: string): boolean {
  return TEST_FILE.test(path);
}

function isSourceFile(path: string): boolean {
  return SOURCE_FILE.test(path) && !isTestFile(path);
}

function makeTestSuggestions(
  files: ChangedFile[],
  findings: Finding[],
): TestSuggestion[] {
  const sourceFiles = files.filter((file) => isSourceFile(file.path));
  const suggestions: TestSuggestion[] = [];

  for (const file of sourceFiles) {
    const path = file.path;
    if (/\/api\/|api\/|route\.[cm]?[jt]sx?$/i.test(path)) {
      suggestions.push({
        title: "Exercise API input and failure paths",
        description:
          "Test valid and malformed inputs, expected status codes, missing resources, and upstream failures.",
        reason:
          "Route changes affect a boundary where malformed input and dependency errors need explicit behavior.",
        files: [path],
      });
    } else if (/\.(?:tsx|jsx)$/.test(path) || /\/components?\//i.test(path)) {
      suggestions.push({
        title: "Check the changed UI states",
        description:
          "Cover the main interaction, empty or invalid input, loading, and recoverable error states; verify keyboard access where controls changed.",
        reason:
          "UI regressions often appear in state transitions and accessibility behavior, not only the default render.",
        files: [path],
      });
    } else if (/\b(?:auth|permission|policy|session|token)\b/i.test(path)) {
      suggestions.push({
        title: "Test authorization boundaries",
        description:
          "Verify allowed and denied users, expired or missing credentials, and attempts to access another user's data.",
        reason:
          "Changes touching identity or permissions can alter which callers are allowed to perform an action.",
        files: [path],
      });
    } else if (/\b(?:migration|schema|model|database|db)\b/i.test(path)) {
      suggestions.push({
        title: "Test data and migration edge cases",
        description:
          "Check empty, duplicate, malformed, and existing records, plus rollback or upgrade behavior where applicable.",
        reason:
          "Data-layer changes can affect existing records and failure recovery as well as new writes.",
        files: [path],
      });
    } else {
      suggestions.push({
        title: `Test behavior changed in ${path.split("/").pop()}`,
        description:
          "Cover normal results, boundary values, invalid input, and the failure behavior of the modified code.",
        reason:
          "These cases help check that the changed behavior remains correct at its boundaries.",
        files: [path],
      });
    }
  }

  for (const finding of findings) {
    if (
      finding.ruleId.includes("secret") ||
      finding.ruleId.includes("credential")
    ) {
      suggestions.push({
        title: "Verify secret handling without a live credential",
        description:
          "Check that configuration loads from the intended secret source and that failures do not print secret values.",
        reason:
          "A hardcoded-value heuristic cannot determine whether a value is real or whether logs expose it.",
        files: [finding.filePath],
      });
    } else if (finding.ruleId.includes("sql")) {
      suggestions.push({
        title: "Test query inputs as data",
        description:
          "Use quotes, delimiter characters, empty values, and unexpected types to confirm values remain parameterized.",
        reason:
          "Interpolated query construction is sensitive to input boundaries and quoting.",
        files: [finding.filePath],
      });
    } else if (finding.ruleId.includes("workflow")) {
      suggestions.push({
        title: "Validate workflow permissions and trigger context",
        description:
          "Check forked pull requests, write permissions, and that untrusted code cannot run with privileged credentials.",
        reason:
          "Workflow security depends on both event type and the permissions available to each job.",
        files: [finding.filePath],
      });
    }
  }

  const seen = new Set<string>();
  return suggestions
    .filter((suggestion) => {
      const key = `${suggestion.title}:${suggestion.files.join(",")}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);
}

function summarizeChanges(files: ChangedFile[], metadata: PullRequestMetadata): string {
  const sourceCount = files.filter((file) => isSourceFile(file.path)).length;
  const configCount = files.filter((file) => CONFIG_FILE.test(file.path)).length;
  const docsCount = files.filter((file) => DOC_FILE.test(file.path)).length;
  const parts = [
    `${metadata.changedFiles} file${metadata.changedFiles === 1 ? "" : "s"} changed`,
    `+${metadata.additions} / −${metadata.deletions} lines`,
    `${sourceCount} source file${sourceCount === 1 ? "" : "s"} inspected`,
  ];
  if (configCount) {
    parts.push(
      `${configCount} configuration file${configCount === 1 ? "" : "s"} inspected`,
    );
  }
  if (docsCount) {
    parts.push(
      `${docsCount} documentation file${docsCount === 1 ? "" : "s"} inspected`,
    );
  }
  return parts.join(" · ");
}

export function analyzePullRequest(input: AnalysisInput): ReviewReport {
  const files = input.files.map((file) => {
    const hasUsablePatch =
      file.patchAvailable &&
      (file.changes === 0 ||
        parsePatchLines(input.patches.get(file.path)).length > 0);
    return hasUsablePatch === file.patchAvailable
      ? file
      : { ...file, patchAvailable: hasUsablePatch };
  });
  const findings: Finding[] = [];
  for (const file of files) {
    for (const finding of analyzeFile(file, input.patches.get(file.path))) {
      findings.push({
        ...finding,
        id: `${finding.ruleId}:${finding.filePath}:${finding.line}`,
      });
    }
  }

  const severityOrder: Record<Severity, number> = {
    critical: 0,
    high: 1,
    medium: 2,
    low: 3,
    info: 4,
  };
  findings.sort(
    (left, right) =>
      severityOrder[left.severity] - severityOrder[right.severity] ||
      left.filePath.localeCompare(right.filePath) ||
      (left.line ?? 0) - (right.line ?? 0),
  );

  const codeFiles = files.filter((file) => isSourceFile(file.path));
  const testFilesChanged = files.some((file) => isTestFile(file.path));
  const docsChanged = files.some((file) => DOC_FILE.test(file.path));
  const missingPatchFiles = files.filter(
    (file) =>
      file.changes > 0 && !file.patchAvailable,
  );
  const attentionFiles = Array.from(
    new Set([
      ...findings.map((finding) => finding.filePath),
      ...missingPatchFiles.map((file) => file.path),
      ...files
        .filter((file) => file.patchTruncated)
        .map((file) => file.path),
    ]),
  );
  const testSuggestions = makeTestSuggestions(files, findings);
  const documentationConcerns: string[] = [];

  if (codeFiles.length > 0 && !testFilesChanged) {
    documentationConcerns.push(
      "No test-file changes were detected. This is a prompt to confirm existing tests cover the changed behavior, not a coverage measurement.",
    );
  }
  if (codeFiles.length > 0 && !docsChanged) {
    documentationConcerns.push(
      "No README or documentation changes were detected. Confirm whether the behavior, setup, or public API needs an update.",
    );
  }

  const hasHighFinding = findings.some(
    (finding) =>
      finding.severity === "critical" || finding.severity === "high",
  );
  const hasMediumFinding = findings.some(
    (finding) => finding.severity === "medium",
  );
  const noPatchData =
    files.length === 0 ||
    files.every((file) => !file.patchAvailable);
  const limitedData =
    input.limitedFiles ||
    input.limitedPatch ||
    input.limitedCommits ||
    noPatchData ||
    missingPatchFiles.length > 0;
  const readiness = limitedData
    ? {
        status: "limited-data" as const,
        label: "Partial data",
        rationale:
          "Some changed-file, patch, or commit data could not be fully inspected. Treat this report as partial and review the full pull request on GitHub.",
      }
    : hasHighFinding || hasMediumFinding
      ? {
          status: "review-recommended" as const,
          label: "Review recommended",
          rationale:
            "The deterministic checks found changes or test questions worth resolving during review; none of these signals alone proves a defect.",
        }
      : {
          status: "looks-reviewable" as const,
          label: "Looks reviewable",
          rationale:
            "No high- or medium-severity rule matched the available added lines. This is not a correctness or security guarantee.",
        };

  const checklist = [
    ...findings.slice(0, 4).map(
      (finding) =>
        `Review ${finding.filePath}${finding.line ? `:${finding.line}` : ""} — ${finding.title.toLowerCase()}.`,
    ),
    ...(testSuggestions.length > 0
      ? [`Run or add focused tests for: ${testSuggestions.slice(0, 2).map((item) => item.title.toLowerCase()).join("; ")}.`]
      : []),
    ...(input.limitedFiles ||
    input.limitedPatch ||
    input.limitedCommits ||
    noPatchData ||
    missingPatchFiles.length > 0
      ? ["Review the full pull request on GitHub; some file, patch, or commit data was unavailable or capped."]
      : []),
    ...(documentationConcerns.length > 0
      ? ["Confirm whether tests or documentation should change with this behavior."]
      : []),
    "Check the pull request's CI results and verify the change against its stated intent.",
  ];

  const limitations = [
    "Analysis is deterministic and heuristic. Findings are review signals, not proof that a vulnerability or defect exists.",
    "Most checks inspect added lines included in GitHub's available patches; workflow checks also use context lines present in those patches. Deleted code is not analyzed.",
    "DiffScope does not execute pull request code, run repository tests, inspect CI results, or calculate test coverage.",
    "Credential patterns are not validated against their issuing service; detected values are never included in the report.",
  ];
  if (input.limitedFiles) {
    limitations.push(
      "GitHub's file-list response is capped at 300 files; this pull request contains more changed files than were inspected.",
    );
  }
  if (input.limitedPatch) {
    limitations.push(
      "Patch analysis was capped at 512,000 characters total and 40,000 characters per file; at least one patch was truncated.",
    );
  }
  if (input.limitedCommits) {
    limitations.push(
      "Commit details were capped at 300 entries; the report may not list every commit in this pull request.",
    );
  }
  if (input.limitedMetadata) {
    limitations.push(
      "Some pull request or commit text was truncated to keep the report bounded; sensitive-looking strings in that metadata are redacted.",
    );
  }
  if (missingPatchFiles.length > 0) {
    limitations.push(
      `${missingPatchFiles.length} changed file${missingPatchFiles.length === 1 ? "" : "s"} had no usable patch from GitHub and were not analyzed.`,
    );
  }

  return {
    source: input.source,
    generatedAt: new Date().toISOString(),
    pullRequest: input.pullRequest,
    files,
    commits: input.commits,
    changeSummary: summarizeChanges(input.files, input.pullRequest),
    readiness,
    findings,
    attentionFiles,
    testSuggestions,
    documentationConcerns,
    checklist: Array.from(new Set(checklist)),
    limitations,
  };
}
