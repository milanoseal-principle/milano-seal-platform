import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { isVASupervisorRole, isVAWorkerRole } from "@/lib/vaAuth";
import { isUuid, sameOrigin, vaTransitionErrorResponse } from "@/lib/va/taskTransitionErrors";

export const dynamic = "force-dynamic";

const ACTIONS = new Set(["approve", "request_correction", "reassign"]);

// Supervisor transitions on VA work: approve submitted work, request a
// correction, or reassign to another eligible VA. Supervisory authority is
// resolved authoritatively here; state and separation of duties are enforced
// atomically by public.va_task_supervise.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "Same-origin request required" }, { status: 403 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isVASupervisorRole(await resolveServerRole(user))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Task not found" }, { status: 404 });
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const action = String(body.action ?? "");
  if (!ACTIONS.has(action)) return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
  const note = typeof body.note === "string" ? body.note : null;

  const admin = createAdminClient();
  let assignee: string | null = null;
  if (action === "reassign") {
    if (!isUuid(body.assigned_to)) return NextResponse.json({ error: "Choose a different eligible VA" }, { status: 400 });
    const { data, error } = await admin.auth.admin.getUserById(body.assigned_to);
    if (error || !data.user || !isVAWorkerRole(await resolveServerRole(data.user))) {
      return NextResponse.json({ error: "Choose a different eligible VA" }, { status: 400 });
    }
    assignee = data.user.id;
  }

  const { error } = await admin.rpc("va_task_supervise", {
    p_task: id, p_supervisor: user.id, p_action: action, p_note: note, p_assignee: assignee,
  });
  if (error) return vaTransitionErrorResponse(error);
  return NextResponse.json({ success: true });
}
