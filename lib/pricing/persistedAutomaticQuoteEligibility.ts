import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { localApprovedCheckoutEnabled } from "@/lib/payments/localApprovedCheckout";
import { calculateCourierCharge } from "@/lib/shippo/courierCredit";
import { createAdminClient } from "@/lib/supabase/admin";
import { toCents } from "./paymentSplit";
import { composeAutomaticQuoteScope, evaluateAutomaticQuoteEligibility } from "./automaticQuoteEligibility";

const nonempty = z.string().trim().min(1);
const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const authority = z.object({
  id: z.string().uuid(),
  approved_by: z.string().uuid(),
  version: nonempty,
  pricing_version: z.literal("canonical-private-v2"),
  effective_at: nonempty,
  expires_at: nonempty,
  discount_authority: z.literal("none"),
  evidence: z.object({
    matter_version: nonempty,
    scope: z.object({
      documentType: nonempty, originState: nonempty, destinationCountry: nonempty,
      tier: z.enum(["signature", "priority", "executive"]),
      executionReviewId: z.string().uuid(), clientRequirementsEvidenceId: z.string().uuid(),
      addOnEvidenceId: z.string().uuid(),
      courier: z.object({ disposition: z.literal("verified"), evidenceId: z.string().uuid(), clientChargeCents: cents }),
      facts: z.record(z.string(), z.unknown()),
    }),
    courier: z.object({
      rate_id: nonempty, snapshot_hash: z.string().regex(/^[0-9a-f]{64}$/),
      selected_at: nonempty, expires_at: nonempty,
      provider_rate_amount: z.string(), tier_credit: cents,
    }),
  }),
});

const reviewRequired = { status: "review_required", reason: "POLICY_REQUIRED" } as const;

/** Resolve authoritative persisted evidence for an isolated checkout candidate. */
export async function resolvePersistedAutomaticQuoteEligibility(matterId: string) {
  if (!localApprovedCheckoutEnabled() || !z.string().uuid().safeParse(matterId).success) return reviewRequired;

  const { data, error } = await createAdminClient().rpc("read_automatic_quote_policy", { p_matter: matterId });
  const parsed = authority.safeParse(data);
  if (error || !parsed.success) return reviewRequired;
  const policy = parsed.data;
  const { scope, courier } = policy.evidence;
  const now = Date.now();
  if (!(Date.parse(courier.selected_at) <= now && now < Date.parse(courier.expires_at))) return reviewRequired;

  try {
    const charge = calculateCourierCharge({
      providerRateAmount: courier.provider_rate_amount, currency: "USD", tier: scope.tier,
    });
    if (!Number.isSafeInteger(charge.providerRateAmountCents)
      || charge.clientCourierChargeCents !== scope.courier.clientChargeCents
      || charge.tierCourierCreditCents !== courier.tier_credit) return reviewRequired;

    const eligibility = evaluateAutomaticQuoteEligibility(scope, {
      id: policy.id, approvedBy: policy.approved_by, effectiveAt: policy.effective_at,
      expiresAt: policy.expires_at, scopes: [scope],
    }, now);
    if (eligibility.status !== "eligible") return eligibility;
    const { preview, projection } = composeAutomaticQuoteScope(scope);
    if (!projection || preview.total === null || toCents(preview.total) !== eligibility.totalCents) return reviewRequired;
    const breakdown = projection.quote.lineItems;
    const quote = {
      pricingVersion: policy.pricing_version,
      totalCents: eligibility.totalCents,
      retainerCents: eligibility.retainerCents,
      finalBalanceCents: eligibility.finalBalanceCents,
      currency: eligibility.currency,
      discountCents: 0,
      courierChargeCents: charge.clientCourierChargeCents,
      tierCreditCents: charge.tierCourierCreditCents,
      eligibleSubtotalCents: toCents(projection.eligibleSubtotal),
      nonDiscountableCents: toCents(projection.nonDiscountableTotal),
      lane: preview.lane,
      executionMethod: projection.executionMethod,
      baseCents: toCents(preview.base),
      witnessCents: breakdown.filter((line) => line.category === "witness")
        .reduce((sum, line) => sum + toCents(line.amount), 0),
      breakdown,
      evidence: policy.evidence,
    };

    return {
      ...eligibility, policyVersion: policy.version, pricingVersion: policy.pricing_version,
      approvalActorId: policy.approved_by, evidence: policy.evidence, quote,
    };
  } catch {
    return reviewRequired;
  }
}

type EligibleQuote = Extract<Awaited<ReturnType<typeof resolvePersistedAutomaticQuoteEligibility>>, { status: "eligible" }>;

/** Call only with a server-authenticated founder and the displayed candidate. */
export async function attestPolicyAuthorizedQuote(matterId: string, founderId: string, reviewed: EligibleQuote) {
  const current = await resolvePersistedAutomaticQuoteEligibility(matterId);
  if (current.status !== "eligible" || current.approvalActorId !== founderId
    || reviewed.policyId !== current.policyId || !isDeepStrictEqual(reviewed.quote, current.quote)) {
    throw Error("AUTOMATIC_QUOTE_REVIEW_REQUIRED");
  }
  const { data, error } = await createAdminClient().rpc("attest_automatic_quote_amounts", {
    p_matter: matterId, p_policy: current.policyId, p_actor: founderId, p_quote: current.quote,
  });
  if (error || !data) throw Error("AUTOMATIC_QUOTE_ATTESTATION_NOT_CONFIRMED");
  return data as string;
}

/** Retain the exact candidate for safe retry after a lost response. */
export async function persistPolicyAuthorizedQuote(matterId: string, candidate: EligibleQuote) {
  if (!localApprovedCheckoutEnabled()) throw Error("AUTOMATIC_QUOTE_CHECKOUT_DISABLED");
  const { data, error } = await createAdminClient().rpc("persist_automatic_quote", {
    p_matter: matterId, p_policy: candidate.policyId, p_quote: candidate.quote,
  });
  if (error || !data) throw Error("AUTOMATIC_QUOTE_PERSISTENCE_NOT_CONFIRMED");
  return data as { quote_id: string; quote_approved_at: string; replayed: boolean };
}
