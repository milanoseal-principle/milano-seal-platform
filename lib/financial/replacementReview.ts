import type { createAdminClient } from "@/lib/supabase/admin";
import { projectMatterFinance } from "./projection";

type Admin = ReturnType<typeof createAdminClient>;
const INVALIDATION_SOURCE = "wise-final-balance-invalidation";
const REVIEW_SOURCE = "wise-final-balance-review";

export async function loadReplacementReviews(admin: Admin) {
  const { data: events, error } = await admin.from("matter_evidence_ledger")
    .select("id,matter_id,occurred_at,source_reference,provider_event_id,evidence_reference,metadata")
    .eq("source", INVALIDATION_SOURCE).order("occurred_at", { ascending: false }).order("id").limit(100);
  if (error) return null;
  if (!events?.length) return [];
  const matterIds = [...new Set(events.map(event => event.matter_id))];
  const [matters, settlements, findings] = await Promise.all([
    admin.from("deals").select("id,deal_id,currency,quote_approved_at,final_total,invoice_retainer,invoice_balance,amount_due,amount_paid,payment_confirmed,payment_status,payment_settlement_status,wise_reference,balance_paid_at,balance_amount_received,balance_payment_status,is_paid_and_released,delivery_status").in("id", matterIds),
    admin.from("wise_provider_settlement_evidence")
      .select("deal_id,provider_resource_id,payment_reference,gross_amount,net_amount,fee_amount,currency,confirmation_result")
      .in("deal_id", matterIds).not("confirmed_at", "is", null),
    admin.from("matter_evidence_ledger").select("source_reference,actor_id,occurred_at,new_value")
      .eq("source", REVIEW_SOURCE).in("source_reference", events.map(event => event.id)),
  ]);
  if (matters.error || settlements.error || findings.error) return null;
  const byMatter = new Map(matters.data.map(row => [row.id, row]));
  const byEvent = new Map(findings.data.map(row => [row.source_reference, row]));
  return events.map(event => {
    const matter = byMatter.get(event.matter_id);
    const finance = matter ? projectMatterFinance(matter, settlements.data.filter(row => row.deal_id === matter.id)) : null;
    return {
      ...event,
      reference: matter?.deal_id ?? event.matter_id,
      originalFinalSettlement: settlements.data.find(row => row.deal_id === event.matter_id && row.provider_resource_id === event.source_reference)?.gross_amount ?? null,
      released: matter?.is_paid_and_released ?? null,
      delivery: matter?.delivery_status ?? null,
      projection: finance?.projection ?? null,
      review: byEvent.get(event.id) ?? null,
    };
  });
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
