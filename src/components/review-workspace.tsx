"use client";

import {
  ArrowRight,
  BadgeCheck,
  CircleAlert,
  Code2,
  FileSearch2,
  GitPullRequest,
  LoaderCircle,
  LockKeyhole,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  WandSparkles,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { ReviewReport } from "@/components/review-report";
import { parsePullRequestUrl } from "@/lib/github/parse-url";
import type { ApiError, ReviewReport as ReviewReportData } from "@/lib/types";

type AnalyzeRequest =
  | { mode: "demo" }
  | { mode: "github"; url: string };

function isApiError(value: unknown): value is ApiError {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "object" &&
    value.error !== null &&
    "message" in value.error &&
    typeof value.error.message === "string"
  );
}

function isReviewReport(value: unknown): value is ReviewReportData {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ReviewReportData>;
  return (
    (candidate.source === "github" || candidate.source === "demo") &&
    typeof candidate.generatedAt === "string" &&
    !!candidate.pullRequest &&
    typeof candidate.pullRequest.title === "string" &&
    Array.isArray(candidate.files) &&
    Array.isArray(candidate.findings) &&
    Array.isArray(candidate.testSuggestions) &&
    Array.isArray(candidate.checklist) &&
    !!candidate.readiness &&
    typeof candidate.readiness.label === "string"
  );
}

export function ReviewWorkspace() {
  const [url, setUrl] = useState("");
  const [report, setReport] = useState<ReviewReportData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");

  async function runAnalysis(input: AnalyzeRequest) {
    setLoading(true);
    setError("");
    setNotice("");
    setReport(null);

    try {
      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      let result: unknown;
      try {
        result = await response.json();
      } catch {
        throw new Error("DiffScope received an unreadable response. Please retry.");
      }

      if (!response.ok) {
        throw new Error(
          isApiError(result)
            ? result.error.message
            : "The analysis request failed. Please retry.",
        );
      }
      if (isApiError(result)) {
        throw new Error(result.error.message);
      }
      if (!isReviewReport(result)) {
        throw new Error("DiffScope returned an incomplete report. Please retry.");
      }
      setReport(result);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "An unexpected error interrupted the analysis.",
      );
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parsePullRequestUrl(url)) {
      setError(
        "That URL doesn't look like a GitHub pull request. Use https://github.com/owner/repository/pull/123.",
      );
      return;
    }
    void runAnalysis({ mode: "github", url });
  }

  function reset() {
    setReport(null);
    setError("");
    setNotice("");
    setUrl("");
  }

  async function copySummary() {
    if (!report) return;
    const summary = [
      `${report.pullRequest.repository}#${report.pullRequest.number}: ${report.pullRequest.title}`,
      report.readiness.label,
      report.changeSummary,
      "",
      ...report.findings.map(
        (finding) =>
          `- [${finding.severity.toUpperCase()}] ${finding.filePath}${finding.line ? `:${finding.line}` : ""} — ${finding.title} (${finding.confidence})`,
      ),
      "",
      ...report.checklist.map((item) => `- [ ] ${item}`),
      "",
      "DiffScope findings are heuristic review signals, not proof of a defect.",
    ].join("\n");

    try {
      await navigator.clipboard.writeText(summary);
      setNotice("Review summary copied.");
    } catch {
      setError("Clipboard access was blocked by the browser. Use Export JSON instead.");
    }
  }

  function downloadReport() {
    if (!report) return;
    const content = JSON.stringify(report, null, 2);
    const url = URL.createObjectURL(
      new Blob([content], { type: "application/json" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `diffscope-${report.pullRequest.repository.replaceAll("/", "-")}-pr-${report.pullRequest.number}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
    setNotice("JSON report downloaded.");
  }

  const parsedUrl = url.trim() ? parsePullRequestUrl(url) : null;

  return (
    <div className="min-h-screen bg-[#f8f7fa]">
      <header className="border-b border-[#ebe7f0] bg-white/90">
        <div className="mx-auto flex h-[68px] w-full max-w-7xl items-center justify-between px-5 sm:px-8">
          <button
            aria-label="DiffScope home"
            className="flex items-center gap-2.5"
            onClick={reset}
            type="button"
          >
            <span className="flex size-9 items-center justify-center rounded-xl bg-[#6c4bb0] text-white shadow-sm shadow-purple-200">
              <ScanSearch size={19} strokeWidth={2.2} />
            </span>
            <span className="text-[17px] font-bold tracking-tight text-[#262032]">
              diff<span className="text-[#7654b2]">scope</span>
            </span>
          </button>
          <div className="hidden items-center gap-2 rounded-full border border-[#e8e2ef] bg-[#fcfbfd] px-3 py-1.5 text-xs font-medium text-slate-600 sm:flex">
            <ShieldCheck size={14} className="text-[#7654b2]" />
            Private by design · no PR code execution
          </div>
          <a
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 transition hover:text-[#6945a7]"
            href="https://github.com"
            target="_blank"
            rel="noreferrer"
          >
            <Code2 size={15} />
            GitHub
          </a>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl px-5 pb-16 pt-8 sm:px-8 sm:pt-11">
        {report ? (
          <ReviewReport
            report={report}
            onCopy={() => void copySummary()}
            onDownload={downloadReport}
            onReset={reset}
            error={error}
            notice={notice}
          />
        ) : (
          <>
            <section className="mx-auto max-w-4xl text-center">
              <div className="mx-auto mb-5 inline-flex items-center gap-2 rounded-full border border-[#e7deef] bg-white px-3 py-1.5 text-xs font-semibold text-[#6d4ba7] shadow-sm">
                <Sparkles size={14} />
                PR intelligence for thoughtful reviews
              </div>
              <h1 className="text-4xl font-semibold leading-[1.12] tracking-[-0.04em] text-[#211b2d] sm:text-5xl">
                Understand the change.
                <span className="block text-[#7654b2]">Review with context.</span>
              </h1>
              <p className="mx-auto mt-5 max-w-2xl text-base leading-7 text-slate-600 sm:text-[17px]">
                Get a grounded summary, deterministic risk signals, and focused test ideas for any public GitHub pull request.
              </p>
            </section>

            <section className="mx-auto mt-9 max-w-3xl rounded-2xl border border-[#e9e4ee] bg-white p-4 shadow-[0_14px_40px_rgba(48,32,75,0.06)] sm:p-6">
              <form onSubmit={handleSubmit}>
                <label
                  className="mb-2.5 block text-left text-sm font-semibold text-[#322a3e]"
                  htmlFor="pull-request-url"
                >
                  Public GitHub pull request
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative min-w-0 flex-1">
                    <GitPullRequest
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                      size={17}
                    />
                    <input
                      autoComplete="url"
                      className="h-12 w-full rounded-xl border border-[#ded8e6] bg-[#fdfcfe] pl-10 pr-3 text-sm text-[#2a2433] outline-none transition placeholder:text-slate-400 focus:border-[#9272c4] focus:ring-4 focus:ring-[#7654b2]/10"
                      id="pull-request-url"
                      onChange={(event) => {
                        setUrl(event.target.value);
                        setError("");
                        setNotice("");
                      }}
                      placeholder="https://github.com/owner/repository/pull/123"
                      value={url}
                    />
                  </div>
                  <button
                    className="button-primary h-12 justify-center px-5 disabled:cursor-not-allowed disabled:opacity-55"
                    disabled={loading}
                    type="submit"
                  >
                    {loading ? (
                      <>
                        <LoaderCircle className="animate-spin" size={16} />
                        Analyzing
                      </>
                    ) : (
                      <>
                        Analyze PR <ArrowRight size={16} />
                      </>
                    )}
                  </button>
                </div>
                <div className="mt-3 flex flex-col justify-between gap-2 text-xs text-slate-500 sm:flex-row sm:items-center">
                  <span className="inline-flex items-center gap-1.5">
                    <LockKeyhole size={13} className="text-[#8c74b0]" />
                    Public PRs only. Repository code is never executed.
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {parsedUrl ? `${parsedUrl.owner}/${parsedUrl.repo} #${parsedUrl.number}` : "No GitHub token required"}
                  </span>
                </div>
              </form>

              <div className="mt-5 flex flex-col items-start justify-between gap-3 border-t border-[#f0edf3] pt-4 sm:flex-row sm:items-center">
                <div>
                  <p className="text-sm font-semibold text-[#332b3d]">
                    Want to explore first?
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Open an illustrative report with no GitHub API request.
                  </p>
                </div>
                <button
                  className="inline-flex items-center gap-2 rounded-lg border border-[#e3dbea] bg-white px-3.5 py-2 text-xs font-semibold text-[#6945a7] transition hover:border-[#cdbde0] hover:bg-[#faf8fd] disabled:opacity-55"
                  disabled={loading}
                  onClick={() => void runAnalysis({ mode: "demo" })}
                  type="button"
                >
                  <FileSearch2 size={15} />
                  Try sample PR
                </button>
              </div>

              {loading && (
                <div
                  aria-live="polite"
                  className="mt-4 flex items-start gap-3 rounded-xl border border-[#e4dcef] bg-[#faf8fd] px-4 py-3"
                  role="status"
                >
                  <LoaderCircle
                    className="mt-0.5 animate-spin text-[#7654b2]"
                    size={17}
                  />
                  <div>
                    <p className="text-sm font-semibold text-[#4d3970]">
                      Reading pull request data
                    </p>
                    <p className="mt-0.5 text-xs leading-5 text-slate-500">
                      Fetching metadata, changed files, commits, and available patches; applying local review rules.
                    </p>
                  </div>
                </div>
              )}
              {error && (
                <div
                  aria-live="assertive"
                  className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-800"
                  role="alert"
                >
                  <CircleAlert className="mt-1 shrink-0" size={16} />
                  <span>{error}</span>
                </div>
              )}
              {notice && (
                <p aria-live="polite" className="mt-3 text-right text-xs text-emerald-700">
                  {notice}
                </p>
              )}
            </section>

            <section className="mx-auto mt-10 grid max-w-5xl gap-4 sm:grid-cols-3">
              <FeatureCard
                icon={<FileSearch2 size={17} />}
                eyebrow="01 · Understand"
                title="Change-aware summaries"
                description="See repository, author, file stats, commits, and the shape of a change before digging into details."
              />
              <FeatureCard
                icon={<ShieldCheck size={17} />}
                eyebrow="02 · Triage"
                title="Explainable risk signals"
                description="Deterministic rules flag patterns worth review, with file and line references when patches provide them."
              />
              <FeatureCard
                icon={<WandSparkles size={17} />}
                eyebrow="03 · Validate"
                title="Practical test guidance"
                description="Get focused edge cases and an actionable checklist—without pretending to measure coverage."
              />
            </section>

            <section className="mx-auto mt-9 flex max-w-5xl flex-col justify-between gap-5 rounded-2xl border border-[#eadfe9] bg-[#fdf9fc] px-5 py-5 sm:flex-row sm:items-center sm:px-6">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#f5e8f0] text-[#b35c84]">
                  <BadgeCheck size={17} />
                </span>
                <div>
                  <h2 className="text-sm font-semibold text-[#352b3d]">
                    Built to assist—not replace—a reviewer
                  </h2>
                  <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-600">
                    Reports inspect added lines in GitHub&apos;s available patches. Heuristics can miss issues or raise false positives; findings are never proof of a vulnerability.
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-slate-500">
                <LockKeyhole size={13} />
                GitHub token stays server-side
              </div>
            </section>

            <footer className="mx-auto mt-8 flex max-w-5xl flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] text-slate-400">
              <span>DiffScope · Pull request intelligence</span>
              <span>•</span>
              <span>No LLM required</span>
              <span>•</span>
              <span>Public repositories only</span>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}

function FeatureCard({
  icon,
  eyebrow,
  title,
  description,
}: {
  icon: React.ReactNode;
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <article className="rounded-xl border border-[#ebe7f0] bg-white p-4 sm:p-5">
      <div className="flex size-8 items-center justify-center rounded-lg bg-[#f1edf7] text-[#7654b2]">
        {icon}
      </div>
      <p className="mt-4 text-[10px] font-bold uppercase tracking-[0.14em] text-[#8a70b2]">
        {eyebrow}
      </p>
      <h2 className="mt-1.5 text-sm font-semibold text-[#2a2433]">{title}</h2>
      <p className="mt-2 text-xs leading-5 text-slate-500">{description}</p>
    </article>
  );
}
