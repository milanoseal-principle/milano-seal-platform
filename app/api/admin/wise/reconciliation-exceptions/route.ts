import { loadReplacementReviews, recordReplacementReview } from "@/lib/financial/replacementReview";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { logActivity } from "@/lib/activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RECOVERY_ROLES = new Set([
  "founder",
  "founder_admin",
  "admin",
  "admin_operator",
  "ops_manager",
]);

async function authorize() {
  const ssr = await createClient();
  const { data: { user } } = await ssr.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  const role = await resolveServerRole(user);
  if (!RECOVERY_ROLES.has(role)) {
    return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) } as const;
  }
  return { user, role } as const;
}

export async function GET() {
  const auth = await authorize();
  if ("error" in auth) return auth.error;

  const admin = createAdminClient();
  const [{ data, error }, replacementReviews] = await Promise.all([admin
    .from("wise_reconciliation_exceptions")
    .select("id,deal_id,matter_reference,status,reason,severity,scheduling_authorized,payment_observed_at,provider_resource_id,amount_due,currency,attempt_count,first_detected_at,last_detected_at,next_action,resolution,resolved_at,updated_at")
    .order("status", { ascending: true })
    .order("severity", { ascending: true })
    .order("last_detected_at", { ascending: false })
    .limit(200), loadReplacementReviews(admin)]);

  if (error || replacementReviews === null) return NextResponse.json({ error: "EXCEPTION_READ_FAILED" }, { status: 503 });
  return NextResponse.json({ ok: true, exceptions: data ?? [], replacementReviews }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const auth = await authorize();
  if ("error" in auth) return auth.error;

  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }

  if (body.action === "review_final_balance") {
    if (req.headers.get("origin") !== new URL(req.url).origin || req.headers.get("sec-fetch-site") === "cross-site") {
      return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
    }
    const { eventId, disposition } = body;
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    if (typeof eventId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(eventId) ||
        (disposition !== "reviewed" && disposition !== "escalated") || !notes || notes.length > 1000) {
      return NextResponse.json({ error: "INVALID_REVIEW" }, { status: 400 });
    }
    const result = await recordReplacementReview(createAdminClient(), eventId, auth.user.id, { disposition, notes });
    return NextResponse.json({ ok: result.status < 300 }, { status: result.status });
  }


  const matterId = String(body.matterId ?? "").trim();
  const paymentReference = String(body.paymentReference ?? "").trim();
  const providerResourceId = String(body.providerResourceId ?? "").trim();
  const currency = String(body.currency ?? "").trim().toUpperCase();
  const evidenceLocator = String(body.evidenceLocator ?? "").trim();
  if (body.action === "invalidate_final_balance") {
    if (req.headers.get("origin") !== new URL(req.url).origin || req.headers.get("sec-fetch-site") === "cross-site") {
      return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
    }
    const { providerEventId, kind, amount, occurredAt } = body;
    if (!matterId || !paymentReference || !providerResourceId || !evidenceLocator ||
        typeof providerEventId !== "string" || (kind !== "refund" && kind !== "reversal") ||
        typeof amount !== "number" || !Number.isFinite(amount) || typeof occurredAt !== "string" ||
        !Number.isFinite(Date.parse(occurredAt)) || !/^[A-Z]{3}$/.test(currency)) {
      return NextResponse.json({ error: "INVALID_INVALIDATION_EVIDENCE" }, { status: 400 });
    }
    const { data, error } = await createAdminClient().rpc("invalidate_wise_final_balance", {
      p_deal_id: matterId, p_reference: paymentReference, p_resource: providerResourceId,
      p_event_id: providerEventId, p_kind: kind, p_currency: currency, p_amount: amount,
      p_occurred_at: occurredAt, p_evidence_locator: evidenceLocator, p_actor: auth.user.id,
    });
    if (error) return NextResponse.json({ error: "WISE_INVALIDATION_REJECTED" }, { status: 409 });
    return NextResponse.json({ ok: true, invalidation: data });
  }
  const settledAt = String(body.settledAt ?? "").trim();
  const grossAmount = Number(body.grossAmount);
  const netAmount = Number(body.netAmount);
  const feeAmount = Number(body.feeAmount);

  if (!matterId || !paymentReference || !providerResourceId || !evidenceLocator || !settledAt) {
    return NextResponse.json({ error: "REQUIRED_EVIDENCE_MISSING" }, { status: 400 });
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    return NextResponse.json({ error: "INVALID_CURRENCY" }, { status: 400 });
  }
  if (![grossAmount, netAmount, feeAmount].every(Number.isFinite)) {
    return NextResponse.json({ error: "INVALID_AMOUNT" }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: deal, error: dealError } = await admin
    .from("deals")
    .select("id,deal_id,payment_confirmed,payment_status,payment_settlement_status")
    .eq("id", matterId)
    .single();
  if (dealError || !deal) {
    return NextResponse.json({ error: "MATTER_NOT_FOUND" }, { status: 404 });
  }

  const actor = `operator:${auth.user.email ?? auth.user.id}`;
  const finalBalance = paymentReference === `${deal.deal_id}-F`;
  const evidence = {
    p_deal_id: matterId,
    p_payment_reference: paymentReference,
    p_provider_resource_id: providerResourceId,
    p_gross_amount: grossAmount,
    p_net_amount: netAmount,
    p_fee_amount: feeAmount,
    p_currency: currency,
    p_settled_at: settledAt,
    p_evidence_locator: evidenceLocator,
    p_actor: actor,
  };
  const { data: result, error } = finalBalance
    ? await admin.rpc("confirm_wise_final_balance_from_provider_notification", evidence)
    : await admin.rpc("confirm_wise_payment_from_provider_notification", evidence);

  if (error) {
    return NextResponse.json({ error: "WISE_RECOVERY_REJECTED", detail: error.message }, { status: 409 });
  }

  if (!finalBalance) await admin
    .from("wise_reconciliation_exceptions")
    .update({
      status: "resolved",
      resolution: "Exact official Wise provider settlement evidence accepted by governed recovery authority.",
      resolved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("deal_id", matterId);

  void logActivity({
    deal_id: deal.deal_id ?? matterId,
    actor,
    action: "payment_updated",
    detail: "Wise provider settlement exception recovered through governed exact-evidence authority.",
    meta: {
      provider_resource_id: providerResourceId,
      payment_reference: paymentReference,
      evidence_scope: "official_wise_provider_settlement",
    },
  }).catch((activityError) => console.error("[wise-recovery] activity log failed", activityError));

  return NextResponse.json({
    ok: true,
    matterId,
    matterReference: deal.deal_id ?? paymentReference,
    canonicalConfirmation: result,
  });
}
