export const dynamic = "force-dynamic";

import Link from "next/link";
import { requireDashboardAccess } from "@/lib/dashboardAuth";
import { createAdminClient } from "@/lib/supabase/admin";
import { ALLIANCE_BINDING_ADMIN_ROLES } from "@/lib/alliance/accountBinding";
import { loadAlliancePerformanceBoard, type AlliancePerformanceBoardRow } from "@/lib/alliance/performanceServer";

export const metadata = { title: "Alliance Partner Performance — The Milano Seal™", robots: { index: false } };

// Founder and administrator view of every partner's recorded performance: standing, licensed
// territory, commission currency, assignment outcomes, corrections and escalations. Every figure is
// computed from persisted assignment rows and events; anything without a recorded basis shows Unknown.
export default async function AlliancePerformancePage() {
  const { role } = await requireDashboardAccess();
  const authorized = ALLIANCE_BINDING_ADMIN_ROLES.has(role);
  let rows: AlliancePerformanceBoardRow[] | null = null;
  if (authorized) {
    try {
      rows = await loadAlliancePerformanceBoard(createAdminClient());
    } catch {
      rows = null;
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-7">
      <div>
        <p className="mb-1 text-[11px] font-medium uppercase tracking-[0.25em] text-gold">
          <Link href="/dashboard/alliance">Alliance OS™</Link> — Partner Performance
        </p>
        <h1 className="font-serif text-3xl text-foreground">Partner Performance</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Recorded assignment outcomes, corrections and escalations for each partner. Figures come only from persisted records; nothing is estimated.
        </p>
      </div>
      {!authorized ? (
        <p role="alert" className="rounded-sm px-4 py-3 text-sm" style={{ border: "1px solid rgba(212,175,55,0.2)", color: "#d4af37" }}>
          Partner performance is limited to founders and administrators.
        </p>
      ) : !rows ? (
        <p role="alert" className="rounded-sm px-4 py-3 text-sm" style={{ border: "1px solid rgba(180,50,50,0.3)", color: "rgba(255,140,140,0.9)" }}>
          Partner performance is unavailable right now. This is not an empty list: the records could not be read.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-white/[0.07] bg-[#0A0A0A] p-8 text-center text-sm text-white/40">No Alliance partner profiles are recorded.</p>
      ) : (
        <ul className="space-y-3" aria-label="Partner performance">
          {rows.map((row) => (
            <PartnerCard key={row.id} row={row} />
          ))}
        </ul>
      )}
    </div>
  );
}

const FIGURES: Array<[keyof AlliancePerformanceBoardRow["performance"], string, (v: number) => string]> = [
  ["assignments_total", "Assignments", String],
  ["active", "Active", String],
  ["completed", "Completed", String],
  ["declined", "Declined", String],
  ["cancelled", "Cancelled", String],
  ["completion_rate", "Completion rate", (v) => `${Math.round(v * 100)}%`],
  ["median_completion_hours", "Median completion", (v) => `${v} h`],
  ["evidence_submissions", "Evidence", String],
  ["corrections_requested", "Corrections requested", String],
  ["corrections_answered", "Corrections answered", String],
  ["escalations", "Escalations", String],
];

function PartnerCard({ row }: { row: AlliancePerformanceBoardRow }) {
  const commission = row.commissionExpires
    ? Date.parse(row.commissionExpires) <= Date.now()
      ? `Expired ${new Date(row.commissionExpires).toLocaleDateString("en-US")}`
      : `Current to ${new Date(row.commissionExpires).toLocaleDateString("en-US")}`
    : "Unknown";
  return (
    <li className="rounded-xl border border-white/[0.07] bg-[#0A0A0A] p-4 sm:p-5" aria-label={`Performance for ${row.name}`}>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <span className="rounded-md border border-[#C6A55A]/20 bg-[#C6A55A]/[0.04] px-2 py-1 font-mono text-[9px] uppercase tracking-[0.14em] text-[#E4CA8C]">
            {row.standing.replaceAll("_", " ")}
          </span>
          <h2 className="mt-3 truncate font-serif text-lg text-white/80">{row.name}</h2>
          <p className="mt-1 text-xs text-white/40">{row.firm ?? "Firm not recorded"}</p>
          <dl className="mt-3 grid gap-1 text-xs text-white/55">
            <div><dt className="inline text-white/35">Territory: </dt><dd className="inline">{row.territory.length ? row.territory.join(", ") : "Unknown"}</dd></div>
            <div><dt className="inline text-white/35">Commission: </dt><dd className="inline">{commission}</dd></div>
            <div><dt className="inline text-white/35">Open corrections: </dt><dd className="inline">{row.openCorrections}</dd></div>
          </dl>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:w-[640px] lg:grid-cols-4">
          {FIGURES.map(([key, label, format]) => {
            const figure = row.performance[key];
            const value = figure.status === "ACTUAL" && figure.value !== null ? format(figure.value) : "Unknown";
            return (
              <div key={key} className="rounded-lg border border-white/[0.06] bg-white/[0.015] p-3" title={figure.basis}>
                <dt className="font-mono text-[9px] uppercase tracking-[0.12em] text-white/35">{label}</dt>
                <dd className="mt-1 text-sm text-white/75">{value}</dd>
              </div>
            );
          })}
        </dl>
      </div>
      {row.recentEscalations.length ? (
        <div className="mt-4 border-t border-white/[0.06] pt-3">
          <h3 className="font-mono text-[9px] uppercase tracking-[0.14em] text-amber-200/70">Recent escalations</h3>
          <ul className="mt-2 space-y-1 text-xs text-white/60" aria-label={`Escalations for ${row.name}`}>
            {row.recentEscalations.map((e) => (
              <li key={e.at + (e.note ?? "")}>
                {new Date(e.at).toLocaleString("en-US")} · {e.matter ?? "Matter reference unavailable"} — {e.note ?? "No note recorded"}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}
