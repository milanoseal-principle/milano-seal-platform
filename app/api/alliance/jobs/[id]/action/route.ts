import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { normalizeUserRole } from "@/lib/auth/roleRedirect";
import { resolveAlliancePartner } from "@/lib/alliance/partnerContext";

export const runtime = "nodejs";

type Action = "accept" | "decline" | "complete";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }

  const role = await resolveServerRole(user);
  const normalizedRole = normalizeUserRole(role);
  if (!normalizedRole || !["alliance", "operator", "admin", "owner"].includes(normalizedRole)) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }

  let body: { action?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }

  const action = body.action as Action | undefined;
  if (!action || !["accept", "decline", "complete"].includes(action)) {
    return NextResponse.json({ error: "INVALID_ACTION" }, { status: 422 });
  }

  const { id: assignmentId } = await params;
  const admin = createAdminClient();

  const { data: existing, error: fetchError } = await admin
    .from("operator_assignments")
    .select("id,operator_id")
    .eq("id", assignmentId)
    .maybeSingle();

  if (fetchError || !existing) {
    return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  }

  // Alliance users may only author their own assignment transition. Top-level
  // operator roles can inspect/assist elsewhere, but this partner action route
  // still never permits cross-operator mutation. operator_assignments.operator_id
  // is an operator_profiles id, reached only through the user's bound account.
  let profileId: string | null;
  try {
    profileId = (await resolveAlliancePartner(user.id, admin))?.profile_id ?? null;
  } catch {
    return NextResponse.json({ error: "ALLIANCE_IDENTITY_UNAVAILABLE" }, { status: 503 });
  }
  if (!profileId || existing.operator_id !== profileId) {
    return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  }

  const { data, error } = await admin.rpc("transition_dispatch_assignment", {
    p_assignment_id: assignmentId,
    p_operator_id: profileId,
    p_action: action,
  });

  if (error || !data) {
    const message = String(error?.message ?? "");
    if (message.includes("PARTNER_NOT_IN_GOOD_STANDING")) {
      return NextResponse.json({ error: "PARTNER_NOT_IN_GOOD_STANDING" }, { status: 403 });
    }
    if (message.includes("CORRECTION_OPEN")) {
      return NextResponse.json({ error: "CORRECTION_OPEN" }, { status: 409 });
    }
    const conflict = message.includes("INVALID_ASSIGNMENT_TRANSITION");
    return NextResponse.json(
      { error: conflict ? "INVALID_ASSIGNMENT_TRANSITION" : "ASSIGNMENT_UPDATE_FAILED" },
      { status: conflict ? 409 : 500 },
    );
  }

  return NextResponse.json({ dispatch: data });
}
