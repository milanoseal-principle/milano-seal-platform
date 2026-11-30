import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid, requireBindingAdmin } from "@/lib/alliance/accountBinding";
import { sameOrigin } from "@/lib/va/taskTransitionErrors";
import { recordSecurityEvent } from "@/lib/security/security-events";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

// POST — revoke an Alliance account: it can no longer see or act on any assignment, because
// resolveAlliancePartner admits only active accounts. Admin-only; reason required; reversible
// only by a later explicit administrative action (no automatic reinstatement).
export async function POST(req: NextRequest, { params }: Params) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const access = await requireBindingAdmin();
  if (!access.ok) return access.response;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { reason?: unknown } | null;
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  if (!isUuid(id) || !reason) return NextResponse.json({ error: "INVALID_REQUEST" }, { status: 400 });
  const admin = createAdminClient();
  const { data, error } = await admin.from("operators")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("id", id).select("id,profile_id,is_active").maybeSingle();
  if (error) return NextResponse.json({ error: "REVOCATION_UNAVAILABLE" }, { status: 503 });
  if (!data) return NextResponse.json({ error: "ACCOUNT_NOT_FOUND" }, { status: 404 });
  await recordSecurityEvent({
    event_name: "ALLIANCE_ACCOUNT_REVOKED", severity: "high", actor: access.actor,
    route: "/api/admin/operators/accounts/[id]/revoke", client_safe: false,
    metadata: { operator_account_id: id, profile_id: data.profile_id, reason },
  });
  return NextResponse.json({ ok: true, operator_id: id, is_active: false });
}
