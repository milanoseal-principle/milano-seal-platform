export const dynamic = "force-dynamic";

import Link from "next/link";
import { NotificationActions } from "./NotificationActions";
import { requireDashboardAccess } from "@/lib/dashboardAuth";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata = {
  title: "Operator Notifications — The Milano Seal™",
  robots: { index: false, follow: false },
};

interface NotificationRow {
  id: string;
  deal_id: string | null;
  channel: string;
  type: string;
  subject: string | null;
  message: string;
  status: string;
  delivery_status: string | null;
  recipient_email: string | null;
  provider_message_id: string | null;
  provider_event_id: string | null;
  delivery_evidence_ref: string | null;
  template_id: string | null;
  template_version: string | null;
  delivery_attempts: number | null;
  send_claimed_at: string | null;
  next_send_at: string | null;
  queued_at: string | null;
  attempted_at: string | null;
  provider_accepted_at: string | null;
  delivered_at: string | null;
  failed_at: string | null;
  bounced_at: string | null;
  suppressed_at: string | null;
  error_classification: string | null;
  provider: string | null;
  error_message: string | null;
  created_at: string;
  read_at: string | null;
  deals: { id: string; deal_id: string | null } | null;
}

function timeLabel(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown time";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function severityFor(row: NotificationRow) {
  const type = row.type.toLowerCase();
  const status = (row.delivery_status??row.status).toLowerCase();
  if (status === "failed" || status === "bounced" || status === "complained" || status === "suppressed" || type.includes("exception") || type.includes("failed") || status==='unknown') return "exception" as const;
  if (type.includes("observed") || type.includes("review") || type.includes("required") || status === "pending") return "action" as const;
  if (status === "delivered" || (row.channel !== "email" && (type.includes("confirmed") || type.includes("delivered")))) return "verified" as const;
  return "info" as const;
}

function tone(severity: ReturnType<typeof severityFor>) {
  if (severity === "exception") return "border-red-500/25 bg-red-500/[0.05] text-red-300";
  if (severity === "action") return "border-amber-500/25 bg-amber-500/[0.05] text-amber-200";
  if (severity === "verified") return "border-emerald-500/20 bg-emerald-500/[0.05] text-emerald-300";
  return "border-white/[0.07] bg-white/[0.02] text-white/55";
}

function actionHref(row: NotificationRow) {
  const matterId = row.deals?.id ?? row.deal_id;
  if (!matterId) return "/dashboard";
  const type = row.type.toLowerCase();
  if (type.includes("payment")) return `/dashboard/deals/${encodeURIComponent(matterId)}`;
  if (type.includes("ron") || type.includes("sign")) return `/dashboard/ron`;
  if (type.includes("apostille")) return `/dashboard/apostille?matter=${encodeURIComponent(matterId)}`;
  if (type.includes("release") || type.includes("courier") || type.includes("delivery")) return `/dashboard/releases?matter=${encodeURIComponent(matterId)}`;
  return `/dashboard/deals/${encodeURIComponent(matterId)}`;
}

function nextAction(row: NotificationRow) {
  const type = row.type.toLowerCase();
  const severity = severityFor(row);
  if (row.delivery_status === "unknown") return "Reconcile the existing send with the provider before retrying.";
  if (severity === "exception") return "Review the recorded failure and provider evidence.";
  if (type.includes("payment_observed")) return "Wise submission is recorded and processing. Scheduling stays locked until settlement is verified.";
  if (type.includes("payment_confirmed")) return "Verified settlement is available to downstream execution and release gates.";
  if (type.includes("ron")) return "Open the Signing Room and follow the current Matter readiness gate.";
  if (type.includes("apostille")) return "Open Apostille Desk and review the canonical submission state.";
  if (type.includes("delivery") || type.includes("courier") || type.includes("release")) return "Open Release Control and verify custody/tracking truth.";
  return "Open the Matter and follow the canonical next action.";
}

const deliveryStatuses = [
  "pending", "provider_accepted", "delivered", "failed", "bounced",
  "complained", "suppressed", "unknown",
];

const textFilters = [
  ["matter", "Matter reference or ID"],
  ["recipient", "Recipient email"],
  ["type", "Notification type"],
  ["providerId", "Provider message ID"],
] as const;

function utcDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? date : null;
}

export default async function OperatorNotificationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireDashboardAccess();
  const params = await searchParams;
  const filter = (name: string) => typeof params[name] === "string" ? params[name].trim() : "";
  const matter = filter("matter");
  const recipient = filter("recipient");
  const type = filter("type");
  const providerId = filter("providerId");
  const status = filter("status");
  const reconciliation = filter("reconciliation") === "1";
  const from = utcDate(filter("from"));
  const through = utcDate(filter("through"));
  const invalidFilters = (filter("from") && !from) || (filter("through") && !through)
    || (from && through && from > through) || (status && !deliveryStatuses.includes(status));

  const supabase = createAdminClient();
  const isMatterId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(matter);
  const matterJoin = matter && !isMatterId ? "deal_id!inner" : "deal_id";
  let query = supabase
    .from("notifications")
    .select(`id, deal_id, channel, type, subject, message, status, delivery_status, provider, error_message,
      error_classification, recipient_email, provider_message_id, provider_event_id, delivery_evidence_ref,
      template_id, template_version, delivery_attempts, queued_at, attempted_at, provider_accepted_at,
      delivered_at, failed_at, bounced_at, suppressed_at, send_claimed_at, next_send_at, created_at, read_at,
      deals:${matterJoin}(id, deal_id)`)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(150);

  if (matter) query = isMatterId ? query.eq("deal_id", matter) : query.eq("deals.deal_id", matter);
  if (recipient) query = query.eq("recipient_email", recipient.toLowerCase());
  if (type) query = query.eq("type", type);
  if (providerId) query = query.eq("provider_message_id", providerId);
  if (reconciliation || status) query = query.eq("delivery_status", reconciliation ? "unknown" : status);
  if (from) query = query.gte("created_at", from.toISOString());
  if (through) query = query.lt("created_at", new Date(through.getTime() + 86_400_000).toISOString());

  const { data, error } = invalidFilters ? { data: null, error: null } : await query;
  const rows = (data ?? []) as unknown as NotificationRow[];
  const unread = rows.filter((row) => !row.read_at).length;
  const action = rows.filter((row) => ["action", "exception"].includes(severityFor(row))).length;
  const exceptions = rows.filter((row) => severityFor(row) === "exception").length;

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-5 sm:p-6 lg:p-8">
      <section className="overflow-hidden rounded-2xl border border-[#C6A65B]/20 bg-[radial-gradient(circle_at_85%_0%,rgba(198,166,91,0.12),transparent_32%),linear-gradient(135deg,#070707,#0b0b0b)] p-5 shadow-[0_26px_90px_rgba(0,0,0,0.36)] sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="font-mono text-[9px] uppercase tracking-[0.28em] text-[#C6A65B]/60">Operator Command / Notification Truth</p>
            <h1 className="mt-2 font-serif text-3xl text-[#F6F1E6]">Notification Center</h1><p className="mt-2 text-xs text-white/50">Up to 150 matching records. Delivery evidence remains provider-backed and is shown separately from provider acceptance.</p>
          </div>
          {!error && !invalidFilters && <div className="grid grid-cols-3 gap-2 sm:min-w-[360px]">
            {[["Unread", unread, "text-white"], ["Action", action, "text-amber-300"], ["Exceptions", exceptions, "text-red-300"]].map(([label, value, color]) => (
              <div key={String(label)} className="rounded-xl border border-white/[0.06] bg-black/25 p-3 text-center">
                <p className={`text-xl font-semibold ${color}`}>{value}</p>
                <p className="mt-1 font-mono text-[8px] uppercase tracking-[0.12em] text-white/30">{label}</p>
              </div>
            ))}
          </div>}
        </div>
      </section>

      <form method="get" className="grid gap-4 rounded-2xl border border-white/10 p-4 sm:grid-cols-2 lg:grid-cols-4">
        {textFilters.map(([name, label]) => (
          <label key={name} className="space-y-1 text-sm text-white/70">
            <span>{label}</span>
            <input name={name} defaultValue={filter(name)} className="block min-h-11 w-full rounded-lg border border-white/15 bg-black p-2 text-white" />
          </label>
        ))}
        <label className="space-y-1 text-sm text-white/70">
          <span>Delivery status</span>
          <select name="status" defaultValue={status} className="block min-h-11 w-full rounded-lg border border-white/15 bg-black p-2 text-white">
            <option value="">All statuses</option>
            {deliveryStatuses.map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
          </select>
        </label>
        {([["from", "From (UTC)"], ["through", "Through (UTC)"]] as const).map(([name, label]) => (
          <label key={name} className="space-y-1 text-sm text-white/70">
            <span>{label}</span>
            <input type="date" name={name} defaultValue={filter(name)} className="block min-h-11 w-full rounded-lg border border-white/15 bg-black p-2 text-white" />
          </label>
        ))}
        <label className="flex min-h-11 items-center gap-2 self-end text-sm text-white/70">
          <input type="checkbox" name="reconciliation" value="1" defaultChecked={reconciliation} />
          Reconciliation required
        </label>
        <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
          <button type="submit" className="min-h-11 rounded-lg border border-[#C6A65B]/50 px-4 text-sm text-[#E4CA8C]">Apply filters</button>
          <Link href="/dashboard/notifications" className="text-sm text-white/70 underline">Clear filters</Link>
        </div>
      </form>

      {invalidFilters ? (
        <p role="alert" className="text-sm text-red-200">Choose a valid status and date range.</p>
      ) : error ? (
        <section className="rounded-2xl border border-red-500/25 bg-red-500/[0.05] p-5 text-sm text-red-200">Notification audit data is unavailable. Refresh to try again.</section>
      ) : rows.length === 0 ? (
        <section className="rounded-2xl border border-white/[0.07] bg-[#090909] p-10 text-center text-sm text-white/35">No notification records match these filters.</section>
      ) : (
        <section className="space-y-3">
          {rows.map((row) => {
            const severity = severityFor(row);
            const matterRef = row.deals?.deal_id ?? row.deal_id ?? "System event";
            return (
              <article key={row.id} className={`rounded-2xl border p-4 sm:p-5 ${tone(severity)}`}>
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-current/20 px-2 py-1 font-mono text-[8px] uppercase tracking-[0.13em]">{severity}</span>
                      <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-white/30">{row.channel} · {(row.delivery_status ?? row.status).replaceAll("_", " ")}</span>
                      {!row.read_at ? <span className="h-1.5 w-1.5 rounded-full bg-[#C6A65B] shadow-[0_0_12px_rgba(198,166,91,0.75)]" aria-label="Unread" /> : null}
                    </div>
                    <p className="mt-3 font-mono text-[9px] uppercase tracking-[0.18em] text-[#C6A65B]/55">{matterRef}</p>
                    <h2 className="mt-1 text-sm font-semibold text-white/90">{row.subject ?? row.type.replaceAll("_", " ")}</h2>
                    <p className="mt-2 text-xs leading-5 text-white/50">{row.message}</p>
                    <details className="mt-3 text-xs text-white/65">
                      <summary className="min-h-8 cursor-pointer py-2">Delivery evidence</summary>
                      <dl className="grid gap-x-4 gap-y-2 break-words sm:grid-cols-2">
                        {[
                          ["Event type", row.type],
                          ["Recipient", row.recipient_email],
                          ["Template", [row.template_id, row.template_version].filter(Boolean).join(" / ")],
                          ["Provider", row.provider],
                          ["Provider message ID", row.provider_message_id],
                          ["Provider event ID", row.provider_event_id],
                          ["Evidence reference", row.delivery_evidence_ref],
                          ["Send attempts", row.delivery_attempts],
                          ["Queued", row.queued_at && timeLabel(row.queued_at)],
                          ["Last send claim", row.send_claimed_at && timeLabel(row.send_claimed_at)],
                          ["Recorded retry time", row.delivery_status === "failed" && !row.provider_message_id
                            && row.delivery_attempts !== null && row.delivery_attempts < 3 && row.next_send_at
                            ? timeLabel(row.next_send_at) : null],
                          ["Attempted", row.attempted_at && timeLabel(row.attempted_at)],
                          ["Accepted", row.provider_accepted_at && timeLabel(row.provider_accepted_at)],
                          ["Delivered", row.delivered_at && timeLabel(row.delivered_at)],
                          ["Failed", row.failed_at && timeLabel(row.failed_at)],
                          ["Bounced", row.bounced_at && timeLabel(row.bounced_at)],
                          ["Suppressed", row.suppressed_at && timeLabel(row.suppressed_at)],
                          ["Failure classification", row.error_classification],
                        ].map(([label, value]) => value == null || value === "" ? null : (
                          <div key={label}><dt className="text-white/45">{label}</dt><dd>{value}</dd></div>
                        ))}
                      </dl>
                    </details>
                    {row.provider === "resend" && row.channel === "email" && (
                      <NotificationActions id={row.id}
                        refresh={Boolean(row.provider_message_id)}
                        reconcile={row.delivery_status === "unknown" && !row.provider_message_id}
                        retry={row.template_id === "canonical_matter_lifecycle_v1" && row.delivery_status === "failed"
                          && row.error_classification === "provider_rejected" && !row.provider_message_id
                          && row.delivery_attempts !== null && row.delivery_attempts < 3} />
                    )}
                    {row.error_message ? <p className="mt-2 text-xs leading-5 text-red-300/80">Provider error: {row.error_message}</p> : null}
                    <div className="mt-4 rounded-xl border border-white/[0.055] bg-black/20 p-3">
                      <p className="font-mono text-[8px] uppercase tracking-[0.14em] text-white/25">Action Required / Next Expected Event</p>
                      <p className="mt-1 text-xs leading-5 text-white/50">{nextAction(row)}</p>
                    </div>
                  </div>
                  <div className="flex min-w-[150px] flex-col gap-2 sm:items-end">
                    <span className="font-mono text-[9px] text-white/25">{timeLabel(row.created_at)}</span>
                    <Link href={actionHref(row)} className="flex min-h-11 w-full items-center justify-center rounded-xl border border-[#C6A65B]/25 bg-[#C6A65B]/[0.055] px-3 py-2 text-xs font-semibold text-[#E4CA8C] transition hover:border-[#C6A65B]/45 hover:bg-[#C6A65B]/[0.09] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C6A65B]/60 sm:w-auto">Open Source Matter →</Link>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
