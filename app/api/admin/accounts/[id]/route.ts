import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { accountGovernanceError, requireAccountGovernor } from "@/lib/auth/accountGovernance";
import { sameOrigin } from "@/lib/va/taskTransitionErrors";

export const runtime = "nodejs";

const body = z.object({
  role: z.string().trim().min(1).max(64).optional(),
  disabled: z.boolean().optional(),
  reason: z.string().trim().min(10).max(1000),
}).strict().refine((value) => value.role !== undefined || value.disabled !== undefined, { message: "CHANGE_REQUIRED" });

// GET /api/admin/accounts/[id] — the account's governed change history (immutable).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAccountGovernor();
  if (!access.ok) return access.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "ACCOUNT_NOT_FOUND" }, { status: 404 });
  const { data, error } = await createAdminClient().from("account_governance_events")
    .select("id,actor_id,action,prior_role,new_role,prior_disabled,new_disabled,reason,sessions_ended,created_at")
    .eq("target_id", id).order("created_at", { ascending: true }).limit(200);
  if (error) return NextResponse.json({ error: "ACCOUNT_HISTORY_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json({ events: data ?? [] }, { headers: { "Cache-Control": "private, no-store" } });
}

// POST /api/admin/accounts/[id] — change role and/or status through govern_account (actor,
// privileged-target, self and last-founder checks; immutable history and audit in one transaction).
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const access = await requireAccountGovernor();
  if (!access.ok) return access.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "ACCOUNT_NOT_FOUND" }, { status: 404 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "INVALID_ACCOUNT_CHANGE" }, { status: 422 });
  const { data, error } = await createAdminClient().rpc("govern_account", {
    p_actor: access.userId, p_target: id, p_role: parsed.data.role ?? null, p_disabled: parsed.data.disabled ?? null, p_reason: parsed.data.reason,
  });
  if (error || !data) return accountGovernanceError(error?.message);
  return NextResponse.json(data);
}
