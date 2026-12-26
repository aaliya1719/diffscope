import type { Severity } from "@/lib/types";

const severityStyles: Record<Severity, string> = {
  critical: "border-rose-200 bg-rose-50 text-rose-700",
  high: "border-orange-200 bg-orange-50 text-orange-700",
  medium: "border-amber-200 bg-amber-50 text-amber-800",
  low: "border-violet-200 bg-violet-50 text-violet-700",
  info: "border-slate-200 bg-slate-50 text-slate-600",
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold capitalize tracking-wide ${severityStyles[severity]}`}
    >
      {severity}
    </span>
  );
}
