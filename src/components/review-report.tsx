"use client";

import {
  ArrowUpRight,
  BookOpenCheck,
  Check,
  CircleAlert,
  ClipboardCheck,
  Code2,
  Download,
  FileCode2,
  GitCommitHorizontal,
  GitPullRequest,
  ListChecks,
  ShieldCheck,
  TestTube2,
} from "lucide-react";
import { useState } from "react";
import { SeverityBadge } from "@/components/severity-badge";
import type { ReviewReport } from "@/lib/types";

type ReviewReportProps = {
  report: ReviewReport;
  onReset: () => void;
  onCopy: () => void;
  onDownload: () => void;
  error: string;
  notice: string;
};

const readinessStyle: Record<ReviewReport["readiness"]["status"], string> = {
  "looks-reviewable": "border-emerald-200 bg-emerald-50 text-emerald-800",
  "review-recommended": "border-amber-200 bg-amber-50 text-amber-800",
  "limited-data": "border-violet-200 bg-violet-50 text-violet-800",
};

const fileStatusColor: Record<string, string> = {
  added: "text-emerald-700",
  removed: "text-rose-700",
  renamed: "text-violet-700",
  modified: "text-slate-500",
};

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function pluralize(value: number, word: string): string {
  return `${value} ${word}${value === 1 ? "" : "s"}`;
}

export function ReviewReport({
  report,
  onReset,
  onCopy,
  onDownload,
  error,
  notice,
}: ReviewReportProps) {
  const [checkedItems, setCheckedItems] = useState<Record<number, boolean>>({});
  const highCount = report.findings.filter(
    (finding) => finding.severity === "high" || finding.severity === "critical",
  ).length;
  const mediumCount = report.findings.filter(
    (finding) => finding.severity === "medium",
  ).length;

  return (
    <section className="mx-auto w-full max-w-6xl pb-16" aria-label="Pull request analysis">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <span>Review workspace</span>
          <span aria-hidden="true">/</span>
          <span className="font-medium text-slate-800">
            {report.pullRequest.repository} #{report.pullRequest.number}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="button-secondary" onClick={onCopy} type="button">
            <ClipboardCheck size={15} />
            Copy summary
          </button>
          <button className="button-secondary" onClick={onDownload} type="button">
            <Download size={15} />
            Export JSON
          </button>
          <button className="button-primary" onClick={onReset} type="button">
            Analyze another
          </button>
        </div>
      </div>
      {error && (
        <div
          aria-live="assertive"
          className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-800"
          role="alert"
        >
          <CircleAlert className="mt-1 shrink-0" size={16} />
          {error}
        </div>
      )}
      {notice && (
        <p
          aria-live="polite"
          className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
          role="status"
        >
          {notice}
        </p>
      )}

      <article className="overflow-hidden rounded-2xl border border-[#e9e5ef] bg-white shadow-[0_12px_40px_rgba(46,31,74,0.05)]">
        <div className="border-b border-[#eeeaf2] px-5 py-6 sm:px-8">
          <div className="flex flex-col justify-between gap-5 md:flex-row md:items-start">
            <div className="min-w-0">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${readinessStyle[report.readiness.status]}`}
                >
                  {report.readiness.status === "looks-reviewable" ? (
                    <ShieldCheck size={14} />
                  ) : (
                    <CircleAlert size={14} />
                  )}
                  {report.readiness.label}
                </span>
                {report.source === "demo" && (
                  <span className="rounded-full bg-[#f4eefb] px-3 py-1.5 text-xs font-medium text-[#6945a7]">
                    Sample PR · illustrative data
                  </span>
                )}
                <span
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium ${report.pullRequest.merged ? "border-violet-200 bg-violet-50 text-violet-700" : report.pullRequest.state === "open" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-50 text-slate-600"}`}
                >
                  {report.pullRequest.merged
                    ? "Merged"
                    : report.pullRequest.state === "open"
                      ? "Open"
                      : "Closed"}
                  {report.pullRequest.draft ? " · Draft" : ""}
                </span>
                <span className="rounded-full border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-500">
                  Deterministic checks
                </span>
              </div>
              <h1 className="max-w-3xl text-2xl font-semibold tracking-tight text-[#211b2d] sm:text-[28px]">
                {report.pullRequest.title}
              </h1>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-500">
                <span className="font-medium text-slate-700">
                  {report.pullRequest.repository}
                </span>
                <span>#{report.pullRequest.number}</span>
                <span>by {report.pullRequest.author}</span>
                <span>Updated {formatDate(report.pullRequest.updatedAt)}</span>
              </div>
              <p className="mt-4 max-w-3xl text-sm leading-6 text-slate-600">
                {report.readiness.rationale}
              </p>
              <p className="mt-2 text-xs font-medium text-slate-400">
                {report.changeSummary}
              </p>
            </div>
            <a
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-[#e5deef] px-4 py-2.5 text-sm font-semibold text-[#62439b] transition hover:border-[#cbb9e5] hover:bg-[#faf8fd]"
              href={report.pullRequest.url}
              target="_blank"
              rel="noreferrer"
            >
              Open on GitHub <ArrowUpRight size={15} />
            </a>
          </div>
        </div>

        <div className="grid grid-cols-2 border-b border-[#eeeaf2] md:grid-cols-4">
          <StatCard label="Files changed" value={report.pullRequest.changedFiles} />
          <StatCard
            label="Commits"
            value={report.pullRequest.commitCount}
            divider
          />
          <div className="border-t border-[#eeeaf2] px-5 py-4 md:border-t-0 md:border-l md:px-6">
            <p className="text-xs font-medium text-slate-500">Lines changed</p>
            <p className="mt-2 flex items-center gap-2 text-lg font-semibold tabular-nums text-[#211b2d]">
              <span className="text-emerald-700">+{report.pullRequest.additions}</span>
              <span className="text-slate-300">/</span>
              <span className="text-rose-600">−{report.pullRequest.deletions}</span>
            </p>
          </div>
          <div className="border-t border-[#eeeaf2] px-5 py-4 md:border-t-0 md:border-l md:px-6">
            <p className="text-xs font-medium text-slate-500">Review signals</p>
            <p className="mt-2 flex items-center gap-2 text-lg font-semibold tabular-nums text-[#211b2d]">
              <span>{report.findings.length}</span>
              <span className="text-xs font-medium text-slate-400">
                {highCount ? `${highCount} high` : ""}
                {highCount && mediumCount ? " · " : ""}
                {mediumCount ? `${mediumCount} medium` : ""}
                {!highCount && !mediumCount ? "no elevated signals" : ""}
              </span>
            </p>
          </div>
        </div>

        <div className="grid gap-8 px-5 py-7 sm:px-8 lg:grid-cols-[minmax(0,1.65fr)_minmax(270px,0.85fr)]">
          <div className="space-y-9">
            <section>
              <SectionHeading
                icon={<ShieldCheck size={17} />}
                title="Potential risks"
                count={report.findings.length}
              />
              {report.findings.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-[#dcd5e5] bg-[#fcfbfd] p-5">
                  <p className="text-sm font-medium text-slate-700">
                    No configured rule matched the available added lines.
                  </p>
                  <p className="mt-1 text-sm leading-6 text-slate-500">
                    That is not a guarantee of correctness or security. Review the full diff and the project&apos;s tests.
                  </p>
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  {report.findings.map((finding) => (
                    <article
                      className="rounded-xl border border-[#ebe7f0] bg-white p-4 sm:p-5"
                      key={finding.id}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <SeverityBadge severity={finding.severity} />
                        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium capitalize text-slate-600">
                          {finding.confidence === "observed"
                            ? "Pattern observed"
                            : "Potential risk"}
                        </span>
                      </div>
                      <h3 className="mt-3 text-sm font-semibold text-[#292233]">
                        {finding.title}
                      </h3>
                      <p className="mt-1.5 text-sm leading-6 text-slate-600">
                        {finding.description}
                      </p>
                      <p className="mt-3 rounded-lg bg-[#f8f6fb] px-3 py-2 font-mono text-xs text-[#60458c]">
                        {finding.filePath}
                        {finding.line ? `:${finding.line}` : ""}
                      </p>
                      <div className="mt-3 flex gap-2 text-sm leading-6 text-slate-600">
                        <span className="mt-0.5 shrink-0 text-[#7654b2]">
                          <Check size={15} />
                        </span>
                        <span>
                          <strong className="font-semibold text-slate-700">
                            Suggested action:
                          </strong>{" "}
                          {finding.recommendation}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section>
              <SectionHeading
                icon={<TestTube2 size={17} />}
                title="Test guidance"
                count={report.testSuggestions.length}
              />
              {report.testSuggestions.length === 0 ? (
                <p className="mt-4 rounded-xl border border-[#ebe7f0] bg-[#fcfbfd] p-4 text-sm leading-6 text-slate-600">
                  No specific test suggestions were generated for the available file types. Confirm the project&apos;s relevant tests still run.
                </p>
              ) : (
                <div className="mt-4 grid gap-3">
                  {report.testSuggestions.map((suggestion) => (
                    <article
                      className="rounded-xl border border-[#ebe7f0] p-4"
                      key={`${suggestion.title}:${suggestion.files.join(",")}`}
                    >
                      <h3 className="text-sm font-semibold text-[#292233]">
                        {suggestion.title}
                      </h3>
                      <p className="mt-1.5 text-sm leading-6 text-slate-600">
                        {suggestion.description}
                      </p>
                      <p className="mt-2 text-xs leading-5 text-slate-500">
                        <span className="font-semibold text-slate-600">Why:</span>{" "}
                        {suggestion.reason}
                      </p>
                      <FileTags files={suggestion.files} />
                    </article>
                  ))}
                </div>
              )}
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Suggestions are based on changed paths and review signals. DiffScope does not run tests or calculate coverage.
              </p>
            </section>

            <section>
              <SectionHeading
                icon={<BookOpenCheck size={17} />}
                title="Documentation & validation"
                count={report.documentationConcerns.length}
              />
              {report.documentationConcerns.length === 0 ? (
                <p className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm leading-6 text-emerald-800">
                  Documentation and test files appear among the changed paths. Their adequacy still needs human review.
                </p>
              ) : (
                <ul className="mt-4 space-y-2">
                  {report.documentationConcerns.map((concern) => (
                    <li
                      className="flex gap-2 rounded-lg bg-[#fbf7fa] px-4 py-3 text-sm leading-6 text-slate-600"
                      key={concern}
                    >
                      <CircleAlert className="mt-0.5 shrink-0 text-[#bd6488]" size={15} />
                      {concern}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <aside className="space-y-7">
            <section>
              <SectionHeading
                icon={<FileCode2 size={17} />}
                title="Changed files"
                count={report.files.length}
              />
              <div className="mt-4 divide-y divide-[#eeeaf2] rounded-xl border border-[#ebe7f0] bg-white">
                {report.files.map((file) => {
                  const fileFindings = report.findings.filter(
                    (finding) => finding.filePath === file.path,
                  );
                  return (
                    <div className="px-3.5 py-3" key={file.path}>
                      <div className="flex items-start gap-2.5">
                        <Code2
                          className="mt-0.5 shrink-0 text-[#8265ae]"
                          size={15}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="break-all font-mono text-xs leading-5 text-slate-700">
                            {file.path}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                            <span className={fileStatusColor[file.status] ?? "text-slate-500"}>
                              {file.status}
                            </span>
                            <span className="text-emerald-700">+{file.additions}</span>
                            <span className="text-rose-600">−{file.deletions}</span>
                            {!file.patchAvailable && (
                              <span className="text-amber-700">patch unavailable</span>
                            )}
                            {file.patchTruncated && (
                              <span className="text-amber-700">patch truncated</span>
                            )}
                          </div>
                          {fileFindings.length > 0 && (
                            <p className="mt-2 text-[11px] font-medium text-[#6945a7]">
                              {pluralize(fileFindings.length, "finding")}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              {report.attentionFiles.length > 0 && (
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {report.attentionFiles.length} file
                  {report.attentionFiles.length === 1 ? "" : "s"} need additional attention.
                </p>
              )}
            </section>

            <section>
              <SectionHeading
                icon={<GitCommitHorizontal size={17} />}
                title="Recent commits"
                count={report.commits.length}
              />
              {report.commits.length === 0 ? (
                <p className="mt-3 text-sm text-slate-500">
                  Commit details were not available.
                </p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {report.commits.slice(0, 5).map((commit) => (
                    <li className="flex gap-2.5" key={commit.sha}>
                      <span className="mt-0.5 rounded bg-[#f3eff8] p-1 text-[#7352a8]">
                        <GitPullRequest size={13} />
                      </span>
                      <div className="min-w-0">
                        <p className="line-clamp-2 text-xs font-medium leading-5 text-slate-700">
                          {commit.message}
                        </p>
                        <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                          {commit.sha} · {commit.author}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {report.pullRequest.body && (
                <details className="mt-4 rounded-lg border border-[#eeeaf2] p-3">
                  <summary className="cursor-pointer text-xs font-semibold text-slate-600">
                    Pull request description
                  </summary>
                  <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-slate-500">
                    {report.pullRequest.body}
                  </p>
                </details>
              )}
            </section>

            <section className="rounded-xl border border-[#e8e1ef] bg-[#faf8fd] p-4">
              <SectionHeading
                icon={<ListChecks size={17} />}
                title="Reviewer checklist"
                count={report.checklist.length}
              />
              <ul className="mt-3 space-y-2.5">
                {report.checklist.map((item, index) => (
                  <li className="flex items-start gap-2.5" key={item}>
                    <input
                      aria-label={`Mark checklist item ${index + 1} complete`}
                      checked={Boolean(checkedItems[index])}
                      className="mt-1 size-3.5 accent-[#7654b2]"
                      onChange={(event) =>
                        setCheckedItems((current) => ({
                          ...current,
                          [index]: event.target.checked,
                        }))
                      }
                      type="checkbox"
                    />
                    <span
                      className={`text-xs leading-5 ${checkedItems[index] ? "text-slate-400 line-through" : "text-slate-600"}`}
                    >
                      {item}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </aside>
        </div>

        <details className="border-t border-[#eeeaf2] bg-[#fcfbfd] px-5 py-4 sm:px-8">
          <summary className="cursor-pointer text-xs font-semibold text-slate-600">
            Analysis limitations
          </summary>
          <ul className="mt-3 grid gap-2 text-xs leading-5 text-slate-500 sm:grid-cols-2">
            {report.limitations.map((limitation) => (
              <li className="flex gap-2" key={limitation}>
                <span className="text-[#8d75b2]">•</span>
                {limitation}
              </li>
            ))}
          </ul>
        </details>
      </article>
      <p className="mt-4 text-center text-xs leading-5 text-slate-400">
        Generated {formatDate(report.generatedAt)} · Signals are heuristics for human review, not security verdicts.
      </p>
    </section>
  );
}

function StatCard({
  label,
  value,
  divider = false,
}: {
  label: string;
  value: number;
  divider?: boolean;
}) {
  return (
    <div
      className={`px-5 py-4 md:px-6 ${divider ? "border-l border-[#eeeaf2]" : ""}`}
    >
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-2 text-lg font-semibold tabular-nums text-[#211b2d]">
        {value}
      </p>
    </div>
  );
}

function SectionHeading({
  icon,
  title,
  count,
}: {
  icon: React.ReactNode;
  title: string;
  count?: number;
}) {
  return (
    <div className="flex items-center gap-2 text-[#7352a8]">
      <span className="flex size-7 items-center justify-center rounded-lg bg-[#f2edf8]">
        {icon}
      </span>
      <h2 className="text-sm font-semibold text-[#2a2433]">{title}</h2>
      {typeof count === "number" && (
        <span className="ml-auto rounded-full bg-[#f3f0f6] px-2 py-0.5 text-[11px] font-semibold text-slate-500">
          {count}
        </span>
      )}
    </div>
  );
}

function FileTags({ files }: { files: string[] }) {
  if (files.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {files.map((file) => (
        <span
          className="max-w-full break-all rounded bg-[#f6f3f9] px-2 py-1 font-mono text-[10px] text-[#6f5794]"
          key={file}
        >
          {file}
        </span>
      ))}
    </div>
  );
}
