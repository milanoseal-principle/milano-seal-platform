import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireDispatchOperator } from "@/lib/dispatch/serverAuth";
import { assignmentErrorResponse } from "@/lib/alliance/assignmentReportErrors";
import { isUuid, sameOrigin } from "@/lib/va/taskTransitionErrors";
import { logActivity } from "@/lib/activity";

export const runtime = "nodejs";

const ACTIONS = new Set(["request_correction", "acknowledge"]);

// Operator review of Alliance assignment work: request a correction (blocks completion until the
// partner answers it) or acknowledge reported progress/evidence. Attributed to the verified operator.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const auth = await requireDispatchOperator();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const action = String(body?.action ?? "");
  if (!body || !ACTIONS.has(action)) return NextResponse.json({ error: "INVALID_ASSIGNMENT_REVIEW" }, { status: 400 });

  const admin = createAdminClient();
  const { data: eventId, error } = await admin.rpc("operator_assignment_review", {
    p_assignment: id, p_actor: auth.actor, p_action: action, p_note: typeof body.note === "string" ? body.note : null,
  });
  if (error) return assignmentErrorResponse(error);
  const { data: assignment } = await admin.from("operator_assignments").select("deal_id").eq("id", id).maybeSingle();
  await logActivity({
    deal_id: (assignment?.deal_id as string | undefined) ?? null, actor: auth.actor,
    action: `alliance_assignment_${action}`, detail: `Operator ${action.replace("_", " ")} on Alliance assignment`,
    meta: { assignment_id: id, assignment_event_id: eventId },
  });
  return NextResponse.json({ ok: true, event_id: eventId }, { status: 201 });
}
