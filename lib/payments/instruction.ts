import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  calculatePaymentAmount,
  generateWisePaymentSession,
} from "@/lib/wise/payments";
import { approvedCheckoutEnabled, localApprovedCheckoutEnabled } from "@/lib/payments/localApprovedCheckout";
import type { PaymentActor } from "@/lib/payments/authorizePaymentRequest";
import type { PaymentType } from "@/lib/wise/reference";


const VALID_PAYMENT_TYPES: PaymentType[] = [
  "retainer",
  "final_balance",
  "rush_upgrade",
  "translation_addon",
  "additional_apostille",
  "supplemental",
];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function minorUnits(value: number): number {
  return Math.round(value * 100);
}

export async function receivePaymentInstruction(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
  adminFactory: typeof createAdminClient = createAdminClient,
  actor?: PaymentActor,
) {
  const { id } = await params;
  if (!id) {
    return NextResponse.json(
      { error: "Missing deal id in path" },
      { status: 400 },
    );
  }

  let body: { paymentType?: PaymentType; quoteVersion?: unknown } = {};
  try {
    if (req.headers.get("content-length") !== "0") {
      body = await req.json();
    }
  } catch {}

  const paymentType: PaymentType = body.paymentType || "retainer";
  if (!VALID_PAYMENT_TYPES.includes(paymentType)) {
    return NextResponse.json(
      { error: `Invalid paymentType: ${paymentType}` },
      { status: 400 },
    );
  }

  const supabase = adminFactory();

  const { data: deal, error: dealError } = await supabase
    .from("deals")
    .select("*")
    .eq(UUID_RE.test(id) ? "id" : "deal_id", id)
    .maybeSingle();

  if (dealError) {
    console.error("[pay] deal lookup failed:", dealError);
    return NextResponse.json(
      { error: "Deal lookup failed", detail: dealError.message },
      { status: 500 },
    );
  }
  if (!deal) {
    return NextResponse.json({ error: "Deal not found" }, { status: 404 });
  }

  if (deal.payment_disposition === "complimentary") {
    return NextResponse.json(
      { error: "Complimentary Matters do not create Wise payment instructions." },
      { status: 409 },
    );
  }

  if (paymentType === "final_balance"
    && ["partially_refunded", "refunded", "reversed"].includes(deal.balance_payment_status)) {
    return NextResponse.json({ error: "FINAL_BALANCE_REPLACEMENT_REVIEW_REQUIRED" }, {
      status: 409, headers: { "Cache-Control": "no-store" },
    });
  }

  // Policy-authorized quotes are an isolated checkout capability. Never let
  // an inactive feature flag or unsupported payment type fall through to the
  // legacy writer, which does not enforce the automatic approval receipt.
  if (deal.quote_approved_by === "automatic-quote-policy"
    && (!localApprovedCheckoutEnabled() || (paymentType !== "retainer" && paymentType !== "final_balance"))) {
    return NextResponse.json({ error: "AUTOMATIC_QUOTE_CHECKOUT_DISABLED" }, {
      status: 409, headers: { "Cache-Control": "no-store" },
    });
  }

  if (paymentType === "final_balance") {
    if (!actor || actor.kind === "intake_capability") {
      return NextResponse.json({ error: "FINAL_BALANCE_AUTHORIZATION_REQUIRED" }, { status: 403 });
    }
    // The stored invoice amount is only a proposal to the locked authority.
    // Full settlement, acceptance, and replay are checked inside the RPC.
    const amount = Number(deal.invoice_balance);
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: "FINAL_BALANCE_REVIEW_REQUIRED" }, { status: 409 });
    }
    const currency = String(deal.currency ?? "");
    let session;
    try {
      session = await generateWisePaymentSession({
        matterId: deal.id, matterReference: deal.deal_id, paymentType, amount, currency,
      });
    } catch {
      return NextResponse.json({ error: "WISE_INSTRUCTION_UNAVAILABLE" }, { status: 503 });
    }
    const { data, error } = await supabase.rpc("issue_final_balance_instruction", {
      p_matter_id: deal.id, p_actor_id: actor.userId, p_amount: amount, p_currency: currency,
      p_reference: session.reference, p_url: session.paymentUrl, p_description: session.description,
    }).single<{
      payment_url: string; reference: string; amount: number; currency: string;
      description: string; payment_status: string; existing: boolean;
    }>();
    if (error || !data) {
      if (error?.code === "42501") {
        return NextResponse.json({ error: "FINAL_BALANCE_AUTHORIZATION_REQUIRED" }, { status: 403 });
      }
      const review = error?.code === "22023" || error?.code === "P0002";
      return NextResponse.json({ error: review ? "FINAL_BALANCE_REVIEW_REQUIRED" : "WISE_INSTRUCTION_UNAVAILABLE" },
        { status: review ? 409 : 503, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({
      paymentUrl: data.payment_url, reference: data.reference, amount: Number(data.amount),
      currency: data.currency, description: data.description, status: data.payment_status, existing: data.existing,
    }, { headers: { "Cache-Control": "no-store" } });
  }

  const amount = calculatePaymentAmount(deal, paymentType);
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json(
      {
        error:
          "Payment amount is not canonically set for this obligation. Complete pricing review before requesting payment.",
      },
      { status: 422 },
    );
  }

  const currency = String(deal.currency || "USD").toUpperCase();

  // The transactional path enforces durable acceptance and issues the retainer atomically.
  if (paymentType === "retainer" && approvedCheckoutEnabled()) {
    const quoteApprovedAt = deal.quote_approved_at;
    if (typeof quoteApprovedAt !== "string" || deal.quote_review_required !== false
      || (body.quoteVersion !== undefined && body.quoteVersion !== quoteApprovedAt)) {
      return NextResponse.json({ error: "APPROVED_RETAINER_REQUIRED" }, { status: 409 });
    }
    let session;
    try {
      session = await generateWisePaymentSession({
        matterId: deal.id,
        matterReference: deal.deal_id,
        paymentType,
        amount,
        currency,
        founderName: deal.assigned_operator || "Nicholas Milano",
      });
    } catch {
      return NextResponse.json({ error: "WISE_INSTRUCTION_UNAVAILABLE" }, { status: 503 });
    }

    const { data, error } = await supabase.rpc("issue_accepted_retainer_instruction", {
      p_matter_id: deal.id,
      p_quote_approved_at: quoteApprovedAt,
      p_amount: amount,
      p_reference: session.reference,
      p_url: session.paymentUrl,
      p_description: session.description,
    }).single<{
      payment_url: string; reference: string; amount: number; currency: string;
      description: string; payment_status: string; existing: boolean;
    }>();
    if (error || !data) {
      const reviewRequired = error?.code === "22023" || error?.code === "P0002";
      return NextResponse.json({
        error: reviewRequired ? "RETAINER_REVIEW_REQUIRED" : "WISE_INSTRUCTION_UNAVAILABLE",
      }, { status: reviewRequired ? 409 : 503 });
    }
    if (data.payment_url !== session.paymentUrl || data.reference !== session.reference
      || Number(data.amount) !== amount || data.currency !== currency) {
      return NextResponse.json({ error: "RETAINER_REVIEW_REQUIRED" }, { status: 409 });
    }
    return NextResponse.json({
      paymentUrl: data.payment_url,
      reference: data.reference,
      amount: Number(data.amount),
      currency: data.currency,
      description: data.description,
      status: data.payment_status,
      existing: data.existing,
    }, { headers: { "Cache-Control": "no-store" } });
  }

  const { data: activePayments, error: activeError } = await supabase
    .from("payments")
    .select("*")
    .eq("matter_id", deal.id)
    .eq("payment_type", paymentType)
    .in("payment_status", ["awaiting_payment", "payment_pending"])
    .order("created_at", { ascending: false })
    .limit(10);

  if (activeError) {
    console.error("[pay] active payment lookup failed:", activeError);
    return NextResponse.json(
      { error: "Payment state lookup failed", detail: activeError.message },
      { status: 500 },
    );
  }

  const matchingPayment = (activePayments ?? []).find(
    (payment) =>
      minorUnits(Number(payment.payment_amount)) === minorUnits(amount) &&
      String(payment.payment_currency || "").toUpperCase() === currency,
  );

  if (matchingPayment) {
    // A pending Wise movement is money-in-motion and must never be silently
    // replaced. An awaiting instruction is safe to reuse only when its amount
    // and currency still exactly equal current canonical Matter truth.
    return NextResponse.json({
      paymentUrl: matchingPayment.wise_payment_url,
      reference: matchingPayment.wise_reference,
      amount: Number(matchingPayment.payment_amount),
      currency: matchingPayment.payment_currency,
      description: matchingPayment.payment_description,
      status: matchingPayment.payment_status,
      existing: true,
    });
  }

  const pendingMismatch = (activePayments ?? []).find(
    (payment) => payment.payment_status === "payment_pending",
  );
  if (pendingMismatch) {
    return NextResponse.json(
      {
        error: "PAYMENT_REVIEW_REQUIRED",
        detail:
          "A Wise payment is already pending for a different amount or currency. Pricing cannot issue a replacement instruction until reconciliation review is complete.",
      },
      { status: 409 },
    );
  }

  // Any unmatched awaiting_payment row is only an unconsumed instruction from
  // an older price. It is safe to invalidate before generating current truth.
  const staleAwaitingIds = (activePayments ?? [])
    .filter((payment) => payment.payment_status === "awaiting_payment")
    .map((payment) => payment.id);

  if (staleAwaitingIds.length > 0) {
    const { error: staleDeleteError } = await supabase
      .from("payments")
      .delete()
      .in("id", staleAwaitingIds);

    if (staleDeleteError) {
      console.error("[pay] stale payment invalidation failed:", staleDeleteError);
      return NextResponse.json(
        { error: "Failed to invalidate stale Wise instruction" },
        { status: 500 },
      );
    }
  }

  let session;
  try {
    session = await generateWisePaymentSession({
      matterId: deal.id,
      matterReference: deal.deal_id,
      paymentType,
      amount,
      currency,
      payerName: deal.client_name,
      payerEmail: deal.email,
      founderName: deal.assigned_operator || "Nicholas Milano",
    });
  } catch (e) {
    console.error("[pay] Wise session creation failed:", e);
    return NextResponse.json(
      {
        error:
          e instanceof Error
            ? e.message
            : "Wise payment session generation failed",
      },
      { status: 502 },
    );
  }

  const { data: payment, error: insertError } = await supabase
    .from("payments")
    .insert({
      matter_id: deal.id,
      wise_payment_url: session.paymentUrl,
      wise_reference: session.reference,
      wise_session_id: session.sessionId,
      payment_type: paymentType,
      payment_amount: amount,
      payment_currency: currency,
      payment_description: session.description,
      payment_status: "awaiting_payment",
      payer_name: deal.client_name,
      payer_email: deal.email,
    })
    .select()
    .single();

  if (insertError) {
    console.error("[pay] payments insert failed:", insertError);
    return NextResponse.json(
      { error: "Failed to record payment", detail: insertError.message },
      { status: 500 },
    );
  }

  // Keep the Deal mirror aligned with the exact payment-row reference because
  // the signed Wise webhook resolves that reference before atomic confirmation.
  const { error: mirrorError } = await supabase
    .from("deals")
    .update({
      wise_reference: payment.wise_reference,
      payment_link: payment.wise_payment_url,
      amount_due: amount,
      payment_status: "unpaid",
      payment_confirmed: false,
      payment_confirmed_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", deal.id);

  if (mirrorError) {
    await supabase.from("payments").delete().eq("id", payment.id);
    console.error("[pay] deal payment mirror failed:", mirrorError);
    return NextResponse.json(
      { error: "Failed to synchronize Wise payment instruction" },
      { status: 500 },
    );
  }

  return NextResponse.json({
    paymentUrl: payment.wise_payment_url,
    reference: payment.wise_reference,
    amount: Number(payment.payment_amount),
    currency: payment.payment_currency,
    description: payment.payment_description,
    status: payment.payment_status,
    mode: session.mode,
  });
}
