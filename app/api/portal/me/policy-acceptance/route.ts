import { isDeepStrictEqual } from "node:util";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { localApprovedCheckoutEnabled } from "@/lib/payments/localApprovedCheckout";
import { getCurrentClientDeal } from "@/lib/portalAuth";
import { acceptanceMismatch, SHA256_PATTERN, SURFACE_PATTERN, type PolicyVersionRow } from "@/lib/policy/acceptance";

export const runtime = "nodejs";

const QUOTE_SURFACE = "client_quote_acceptance";
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function quoteResponse(data: unknown, error: { code?: string } | null, receipt?: { acceptance_id: string; accepted_at: string }) {
  const headers = { "Cache-Control": "no-store" };
  if (error?.code === "42501") {
    return NextResponse.json({ ok: false, code: "MATTER_NOT_FOUND" }, { status: 404, headers });
  }
  if (error?.code === "22023") {
    return NextResponse.json({ ok: false, code: "CLIENT_QUOTE_REVIEW_REQUIRED" }, { status: 409, headers });
  }
  if (error || !data) {
    return NextResponse.json({ ok: false, code: "CLIENT_QUOTE_UNAVAILABLE" }, { status: 503, headers });
  }
  return NextResponse.json({ ok: true, data, ...(receipt ? { receipt } : {}) }, { headers });
}


// POST /api/portal/me/policy-acceptance — the signed-in client accepts the exact policy version shown,
// for their own Matter only. A client checkbox alone is never authority; this server record is.
export async function POST(req: NextRequest) {
  const server = await createClient();
  const { data: { user } } = await server.auth.getUser();
  if (!user?.id || !user.email) return NextResponse.json({ ok: false, code: "UNAUTHORIZED" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const dealId = typeof body.deal_id === "string" ? body.deal_id : null;
  const versionId = typeof body.policy_version_id === "string" ? body.policy_version_id : "";
  const surface = typeof body.surface === "string" ? body.surface : "";
  if (surface === QUOTE_SURFACE) {
    if (!localApprovedCheckoutEnabled()) return NextResponse.json({ ok: false }, { status: 404 });
    if (req.headers.get("origin") !== req.nextUrl.origin) {
      return NextResponse.json({ ok: false, code: "ORIGIN_REQUIRED" }, { status: 403 });
    }
    const offer = body.offer;
    if (!dealId || !UUID.test(dealId) || !offer || typeof offer !== "object" || Array.isArray(offer)) {
      return NextResponse.json({ ok: false, code: "INVALID_ACCEPTANCE" }, { status: 422 });
    }
    const { data, error } = await createAdminClient().rpc("accept_client_quote_offer", {
      p_matter_id: dealId, p_actor_id: user.id, p_offer: offer,
    });
    return quoteResponse(data, error);
  }

  const shownSha = typeof body.content_sha256 === "string" ? body.content_sha256 : "";
  if (!dealId || !versionId || !SURFACE_PATTERN.test(surface) || !SHA256_PATTERN.test(shownSha)) {
    return NextResponse.json({ ok: false, code: "INVALID_ACCEPTANCE" }, { status: 422 });
  }

  const ctx = await getCurrentClientDeal(dealId);
  if (!ctx?.deal || ctx.deal.id !== dealId) return NextResponse.json({ ok: false, code: "MATTER_NOT_FOUND" }, { status: 404 });

  const admin = createAdminClient();
  const { data: version } = await admin
    .from("policy_versions")
    .select("id, policy_type, version, content_sha256, effective_at, status, required_surfaces")
    .eq("id", versionId)
    .maybeSingle();
  const mismatch = acceptanceMismatch((version as PolicyVersionRow | null) ?? null, shownSha);
  if (mismatch || !version) return NextResponse.json({ ok: false, code: mismatch }, { status: 409 });

  const idempotencyKey = `${dealId}:${version.id}:${user.id}`;
  const { error } = await admin.from("policy_acceptances").insert({
    policy_version_id: version.id,
    policy_type: version.policy_type,
    version: version.version,
    content_sha256: version.content_sha256,
    effective_at: version.effective_at,
    actor_user_id: user.id,
    actor_email: user.email,
    matter_id: dealId,
    surface,
    required: (version.required_surfaces as string[]).includes(surface),
    request_metadata: { user_agent_present: Boolean(req.headers.get("user-agent")) },
    idempotency_key: idempotencyKey,
  });
  if (error?.code === "23505") return NextResponse.json({ ok: true, duplicate: true });
  if (error) return NextResponse.json({ ok: false, code: "POLICY_ACCEPTANCE_REJECTED" }, { status: 409 });
  return NextResponse.json({ ok: true, policy_type: version.policy_type, version: version.version }, { status: 201 });
}


export async function GET(req: NextRequest) {
  const dealId = req.nextUrl.searchParams.get("deal_id");
  if (req.nextUrl.searchParams.get("surface") === QUOTE_SURFACE) {
    if (!localApprovedCheckoutEnabled()) return NextResponse.json({ ok: false }, { status: 404 });
    const server = await createClient();
    const { data: { user } } = await server.auth.getUser();
    if (!user?.id) return NextResponse.json({ ok: false, code: "UNAUTHORIZED" }, { status: 401 });
    if (!dealId || !UUID.test(dealId)) {
      return NextResponse.json({ ok: false, code: "MATTER_ID_REQUIRED" }, { status: 422 });
    }
    const admin = createAdminClient();
    const { data, error } = await admin.rpc("read_client_quote_offer", {
      p_matter_id: dealId, p_actor_id: user.id,
    });
    if (error || !data) return quoteResponse(data, error);
    const legacyKey = `client-quote-accepted:${dealId}:${data.quote_id}`;
    const { data: accepted, error: receiptError } = await admin.from("matter_evidence_ledger")
      .select("id,occurred_at,new_value")
      .eq("matter_id", dealId).eq("actor_id", user.id)
      .eq("source", "client_quote_acceptance").eq("event_type", "canonical_quote_accepted")
      .in("provider_event_id", [`${legacyKey}:${data.terms_id}`, legacyKey]);
    if (receiptError) return quoteResponse(null, receiptError);
    const exact = accepted?.find((row) => isDeepStrictEqual(row.new_value, data));
    const receipt = exact ? { acceptance_id: exact.id, accepted_at: exact.occurred_at } : undefined;
    return quoteResponse(data, null, receipt);
  }

  if (!dealId) return NextResponse.json({ ok: false, code: "MATTER_ID_REQUIRED" }, { status: 422 });
  const ctx = await getCurrentClientDeal(dealId);
  if (!ctx?.deal || ctx.deal.id !== dealId) return NextResponse.json({ ok: false, code: "MATTER_NOT_FOUND" }, { status: 404 });
  const { data, error } = await createAdminClient().from("policy_acceptances")
    .select("policy_version_id,accepted_at,surface").eq("matter_id", dealId)
    .order("accepted_at", { ascending: false }).limit(500);
  if (error) return NextResponse.json({ ok: false, code: "POLICY_ACCEPTANCES_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json({ ok: true, acceptances: data ?? [] });
}
