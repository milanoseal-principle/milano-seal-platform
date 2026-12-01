"use client";

import { motion } from "framer-motion";
import { useApi } from "@/hooks/useApi";
import { Clock } from "lucide-react";

const EASE = [0.16, 1, 0.3, 1] as const;

interface SupervisionReport {
  observed_at: string;
  completion_date_utc: string;
  stagnation_hours: number;
  pending: number;
  in_progress: number;
  review: number;
  escalated: number;
  overdue: number;
  stagnant: number;
  completed_today: number;
}

interface TasksResponse {
  completed_today?: number | null;
  completion_date_utc?: string;
  report?: SupervisionReport | null;
}

export function VADailyCompletionTracker({ supervisor = false }: { supervisor?: boolean } = {}) {
  const { data, isLoading, error, refetch } = useApi<TasksResponse>(
    supervisor ? "/api/va/tasks?scope=supervision" : "/api/va/tasks",
  );
  const report = data?.report;
  const completedToday = data?.completed_today;
  const unavailable = Boolean(error) || (supervisor ? !report : completedToday == null);
  const metrics = report ? [
    { label: "Pending", value: report.pending },
    { label: "In progress", value: report.in_progress },
    { label: "Awaiting review", value: report.review },
    { label: "Escalated", value: report.escalated },
    { label: "Overdue", value: report.overdue },
    { label: `No update for ${report.stagnation_hours}h or more`, value: report.stagnant },
    { label: "Completed today · UTC", value: report.completed_today },
  ] : [];

  return (
    <motion.section
      aria-label={supervisor ? "VA supervision report" : "Daily task completions"}
      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.52, ease: EASE }}
      className="rounded-sm" style={{ background: "rgba(8,5,1,0.99)", border: "1px solid rgba(255,255,255,0.05)" }}
    >
      <div className="px-5 pt-5 pb-4 flex flex-wrap items-center justify-between gap-3" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
        <div>
          <p className="text-[9px] font-mono tracking-[0.3em] text-[#D4AF37]/60">{supervisor ? "SUPERVISION · TASK LEDGER" : "DAILY COMPLETION TRACKER"}</p>
          <h2 className="mt-1 text-sm font-light text-white/75" style={{ fontFamily: "var(--font-playfair),Georgia,serif" }}>{supervisor ? "VA workload and performance" : "Today’s Completions"}</h2>
        </div>
        <button type="button" onClick={() => void refetch()} disabled={isLoading} className="flex min-h-9 items-center gap-2 rounded-sm border border-white/10 px-3 text-xs text-white/70 disabled:opacity-40">
          <Clock aria-hidden="true" size={13} /> Refresh
        </button>
      </div>
      <div className="px-5 py-5" aria-live="polite">
        {isLoading ? <p className="text-sm text-white/50">Loading task ledger…</p> : unavailable ? (
          <p role="alert" className="text-sm text-amber-200">{supervisor ? "The supervision report is unavailable. No workload figures can be confirmed." : "Completion count is unavailable. This is not a zero count."} Refresh to retry.</p>
        ) : supervisor && report ? (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {metrics.map(({ label, value }) => (
                <div key={label} className="min-w-0 rounded-sm border border-white/10 p-3">
                  <dt className="text-xs text-white/60 break-words">{label}</dt>
                  <dd className="mt-2 text-2xl tabular-nums text-[#E1CC96]">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-xs leading-relaxed text-white/50">Ledger counts observed {report.observed_at.replace("T", " ").replace("Z", " UTC")}. Counts are read independently; overdue and inactivity indicators can overlap. The {report.stagnation_hours}-hour inactivity window is an advisory review signal, not an SLA or an automatic escalation.</p>
          </>
        ) : (
          <div className="flex items-center gap-4">
            <span className="text-4xl font-light tabular-nums text-[#E1CC96]">{completedToday}</span>
            <div>
              <p className="text-xs font-mono text-[#D4AF37]/65">TASKS COMPLETED</p>
              <p className="mt-1 text-xs text-white/50">{data?.completion_date_utc ?? "Today"} · UTC · assigned to you</p>
            </div>
          </div>
        )}
      </div>
    </motion.section>
  );
}
