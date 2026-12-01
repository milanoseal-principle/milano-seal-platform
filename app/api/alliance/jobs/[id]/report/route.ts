import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { resolveAlliancePartner, ALLIANCE_ACCOUNT_ROLES } from "@/lib/alliance/partnerContext";
import { assignmentErrorResponse } from "@/lib/alliance/assignmentReportErrors";
import { isUuid, sameOrigin } from "@/lib/va/taskTransitionErrors";
import { logActivity } from "@/lib/activity";

export const runtime = "nodejs";

const KINDS = new Set(["progress", "evidence", "correction_response", "escalation"]);

async function partnerProfile() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  if (!ALLIANCE_ACCOUNT_ROLES.has(await resolveServerRole(user))) {
    return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) } as const;
  }
  const admin = createAdminClient();
  try {
    const partner = await resolveAlliancePartner(user.id, admin);
    if (!partner?.profile_id) return { error: NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 }) } as const;
    return { admin, profileId: partner.profile_id, userId: user.id } as const;
  } catch {
    return { error: NextResponse.json({ error: "ALLIANCE_IDENTITY_UNAVAILABLE" }, { status: 503 }) } as const;
  }
}

// GET — the partner's own reporting history on one of its assignments (persists across reloads).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const context = await partnerProfile();
  if ("error" in context) return context.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  const { data: assignment } = await context.admin.from("operator_assignments")
    .select("id,operator_id,assignment_status,correction_open").eq("id", id).maybeSingle();
  if (!assignment || assignment.operator_id !== context.profileId) {
    return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  }
  const { data, error } = await context.admin.from("operator_assignment_events")
    .select("id,actor_type,event_type,note,evidence_file_id,created_at").eq("assignment_id", id).order("created_at");
  if (error) return NextResponse.json({ error: "ASSIGNMENT_HISTORY_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json({
    assignment: { id, status: assignment.assignment_status, correction_open: assignment.correction_open },
    events: data ?? [],
  });
}

// POST — report progress, submit evidence (a document on the same Matter) or answer a correction.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const context = await partnerProfile();
  if ("error" in context) return context.error;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const kind = String(body?.kind ?? "");
  if (!body || !KINDS.has(kind)) return NextResponse.json({ error: "INVALID_ASSIGNMENT_REPORT" }, { status: 400 });
  const evidence = body.evidence_file_id ?? null;
  if (evidence !== null && !isUuid(evidence)) return NextResponse.json({ error: "ASSIGNMENT_EVIDENCE_INVALID" }, { status: 400 });

  const { data: eventId, error } = await context.admin.rpc("partner_assignment_report", {
    p_assignment: id, p_profile: context.profileId, p_kind: kind,
    p_note: typeof body.note === "string" ? body.note : null, p_evidence_file: evidence,
  });
  if (error) return assignmentErrorResponse(error);
  const { data: assignment } = await context.admin.from("operator_assignments").select("deal_id").eq("id", id).maybeSingle();
  await logActivity({
    deal_id: (assignment?.deal_id as string | undefined) ?? null, actor: `alliance:${context.profileId}`,
    action: `alliance_assignment_${kind}`, detail: `Alliance partner ${kind.replace("_", " ")} recorded`,
    meta: { assignment_id: id, assignment_event_id: eventId },
  });
  return NextResponse.json({ ok: true, event_id: eventId }, { status: 201 });
}
