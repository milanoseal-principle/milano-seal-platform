import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";
import { canVerifyAlliance } from "@/lib/alliance/verificationAuthority";
import { persistEligibilityCheck } from "@/lib/alliance/operatorEligibilityGate";
import { recordSecurityEvent } from "@/lib/security/security-events";
import { isUuid, sameOrigin } from "@/lib/va/taskTransitionErrors";

export const runtime = "nodejs";

// Individually verified compliance items. compliance_ready is derived from them and may be set
// only when every required item is verified; nothing here can mark readiness on its own.
const ITEMS = [
  "e_o_insurance_verified", "background_check_passed", "notary_commission_verified",
  "state_license_verified", "data_handling_agreement", "brand_guidelines_accepted", "nna_certified",
] as const;
const REQUIRED = ["e_o_insurance_verified", "background_check_passed", "notary_commission_verified", "data_handling_agreement"] as const;

type Params = { params: Promise<{ id: string }> };

// POST /api/admin/operators/[id]/compliance — record compliance review findings (administrators).
export async function POST(req: NextRequest, { params }: Params) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const access = await requireOperatorApiAccess();
  if (!access.ok) return access.response;
  if (!canVerifyAlliance(access.role)) return NextResponse.json({ error: "VERIFICATION_AUTHORITY_REQUIRED" }, { status: 403 });
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const notes = typeof body?.notes === "string" ? body.notes.trim().slice(0, 1000) : "";
  if (!isUuid(id) || !body || !notes) return NextResponse.json({ error: "INVALID_REQUEST" }, { status: 400 });

  const admin = createAdminClient();
  const { data: current, error: readError } = await admin.from("operator_compliance_status").select("*").eq("operator_id", id).maybeSingle();
  if (readError) return NextResponse.json({ error: "COMPLIANCE_UNAVAILABLE" }, { status: 503 });
  if (!current) return NextResponse.json({ error: "OPERATOR_NOT_FOUND" }, { status: 404 });

  const next: Record<string, unknown> = {};
  for (const item of ITEMS) if (typeof body[item] === "boolean") next[item] = body[item];
  const merged = { ...current, ...next } as Record<string, unknown>;
  const ready = REQUIRED.every(item => merged[item] === true);
  const { error } = await admin.from("operator_compliance_status").update({
    ...next, compliance_ready: ready, notes, reviewed_at: new Date().toISOString(), reviewed_by: access.actor,
    updated_at: new Date().toISOString(),
  }).eq("operator_id", id);
  if (error) return NextResponse.json({ error: "COMPLIANCE_UPDATE_FAILED" }, { status: 500 });

  await recordSecurityEvent({
    event_name: "ALLIANCE_COMPLIANCE_REVIEWED", severity: "high", actor: access.actor,
    route: "/api/admin/operators/[id]/compliance", client_safe: false,
    metadata: { operator_id: id, changed: Object.keys(next).join(","), compliance_ready: ready },
  });
  let eligibility = null;
  try {
    eligibility = await persistEligibilityCheck(id);
  } catch {
    eligibility = null;
  }
  return NextResponse.json({ ok: true, compliance_ready: ready, eligibility });
}
