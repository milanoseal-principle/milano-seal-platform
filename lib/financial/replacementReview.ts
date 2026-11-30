import type { createAdminClient } from "@/lib/supabase/admin";
import { projectMatterFinance } from "./projection";

type Admin = ReturnType<typeof createAdminClient>;
const INVALIDATION_SOURCE = "wise-final-balance-invalidation";
const REVIEW_SOURCE = "wise-final-balance-review";

const PAGE_SIZE = 100;
const RESOLVED_HISTORY_LIMIT = 100;
const MATTER_COLUMNS = "id,deal_id,currency,quote_approved_at,final_total,invoice_retainer,invoice_balance,amount_due,amount_paid,payment_confirmed,payment_status,payment_settlement_status,wise_reference,balance_paid_at,balance_amount_received,balance_payment_status,is_paid_and_released,delivery_status";

type InvalidationEvent = {
  id: string;
  matter_id: string;
  occurred_at: string;
  source_reference: string | null;
  provider_event_id: string | null;
  evidence_reference: string | null;
  metadata: unknown;
};
type Page<T> = { data: T[] | null; error: unknown };

function chunks<T>(items: T[], size = PAGE_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Keyset-paginates by id until exhausted; null on any read failure. */
async function readAll<T extends { id: string }>(read: (after?: string) => PromiseLike<Page<T>>): Promise<T[] | null> {
  const rows: T[] = [];
  let after: string | undefined;
  while (true) {
    const { data, error } = await read(after);
    if (error) return null;
    if (!data?.length) return rows;
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
    after = data[data.length - 1].id;
  }
}

/** Runs a bounded `.in()` read per chunk of ids; null on any read failure. */
async function readChunked<T>(ids: string[], read: (chunk: string[]) => PromiseLike<Page<T>>): Promise<T[] | null> {
  const rows: T[] = [];
  for (const chunk of chunks(ids)) {
    const { data, error } = await read(chunk);
    if (error) return null;
    rows.push(...(data ?? []));
  }
  return rows;
}

/**
 * Governed replacement review queue.
 *
 * Every invalidation event is read (keyset pagination), so an older
 * unresolved case can never fall out of reach behind a fixed row limit.
 * An entry is always returned while it is unreviewed or while its Matter is
 * not financially cleared: recording review findings does not clear the
 * financial state, authorize payment or erase invalidation evidence. Only
 * reviewed entries on financially cleared Matters are bounded, to the most
 * recent RESOLVED_HISTORY_LIMIT. Unresolved entries are ordered oldest first.
 */
export async function loadReplacementReviews(admin: Admin) {
  const events = await readAll<InvalidationEvent>(after => {
    let request = admin.from("matter_evidence_ledger")
      .select("id,matter_id,occurred_at,source_reference,provider_event_id,evidence_reference,metadata")
      .eq("source", INVALIDATION_SOURCE).order("id").limit(PAGE_SIZE);
    if (after) request = request.gt("id", after);
    return request as unknown as PromiseLike<Page<InvalidationEvent>>;
  });
  if (events === null) return null;
  if (!events.length) return [];
  const matterIds = [...new Set(events.map(event => event.matter_id))];
  const eventIds = events.map(event => event.id);
  const [matters, settlements, findings] = await Promise.all([
    readChunked<Record<string, unknown> & { id: string }>(matterIds, chunk =>
      admin.from("deals").select(MATTER_COLUMNS).in("id", chunk) as unknown as PromiseLike<Page<Record<string, unknown> & { id: string }>>),
    readChunked<{ deal_id: string; provider_resource_id: string | null; payment_reference: string; gross_amount: unknown; net_amount: unknown; fee_amount: unknown; currency: string; confirmation_result: unknown }>(matterIds, chunk =>
      admin.from("wise_provider_settlement_evidence")
        .select("deal_id,provider_resource_id,payment_reference,gross_amount,net_amount,fee_amount,currency,confirmation_result")
        .in("deal_id", chunk).not("confirmed_at", "is", null) as unknown as PromiseLike<Page<never>>),
    readChunked<{ source_reference: string; actor_id: string | null; occurred_at: string; new_value: unknown }>(eventIds, chunk =>
      admin.from("matter_evidence_ledger").select("source_reference,actor_id,occurred_at,new_value")
        .eq("source", REVIEW_SOURCE).in("source_reference", chunk) as unknown as PromiseLike<Page<never>>),
  ]);
  if (matters === null || settlements === null || findings === null) return null;
  const byMatter = new Map(matters.map(row => [row.id, row]));
  const byEvent = new Map(findings.map(row => [row.source_reference, row]));
  const entries = events.map(event => {
    const matter = byMatter.get(event.matter_id);
    const finance = matter ? projectMatterFinance(matter, settlements.filter(row => row.deal_id === matter.id)) : null;
    const review = byEvent.get(event.id) ?? null;
    const projection = finance?.projection ?? null;
    return {
      ...event,
      reference: (matter?.deal_id as string | undefined) ?? event.matter_id,
      originalFinalSettlement: settlements.find(row => row.deal_id === event.matter_id && row.provider_resource_id === event.source_reference)?.gross_amount ?? null,
      released: (matter?.is_paid_and_released as boolean | undefined) ?? null,
      delivery: (matter?.delivery_status as string | undefined) ?? null,
      projection,
      review,
      unresolved: review === null || projection === null || !projection.financiallyCleared,
    };
  });
  const byTime = (a: { occurred_at: string; id: string }, b: { occurred_at: string; id: string }) =>
    Date.parse(a.occurred_at) - Date.parse(b.occurred_at) || a.id.localeCompare(b.id);
  const unresolved = entries.filter(entry => entry.unresolved).sort(byTime);
  const history = entries.filter(entry => !entry.unresolved).sort((a, b) => byTime(b, a)).slice(0, RESOLVED_HISTORY_LIMIT);
  return [...unresolved, ...history];
}

export async function recordReplacementReview(admin: Admin, eventId: string, actorId: string, finding: {
  disposition: "reviewed" | "escalated";
  notes: string;
}) {
  const { data: event, error } = await admin.from("matter_evidence_ledger")
    .select("id,matter_id").eq("id", eventId).eq("source", INVALIDATION_SOURCE).maybeSingle();
  if (error) return { status: 503 };
  if (!event) return { status: 404 };
  const operation = `${REVIEW_SOURCE}:${eventId}`;
  const written = await admin.from("matter_evidence_ledger").insert({
    matter_id: event.matter_id, event_type: "WISE_FINAL_BALANCE_REVIEW_RECORDED", domain: "reconciliation",
    actor_type: "operator", actor_id: actorId, source: REVIEW_SOURCE, source_reference: eventId,
    provider_event_id: operation, new_value: finding,
  });
  if (!written.error) return { status: 201 };
  if (written.error.code !== "23505") return { status: 503 };
  const existing = await admin.from("matter_evidence_ledger").select("actor_id,new_value")
    .eq("provider_event_id", operation).eq("source", REVIEW_SOURCE).maybeSingle();
  if (existing.error) return { status: 503 };
  const value = existing.data?.new_value as typeof finding | null;
  return { status: existing.data?.actor_id === actorId &&
    value?.disposition === finding.disposition && value?.notes === finding.notes ? 200 : 409 };
}
