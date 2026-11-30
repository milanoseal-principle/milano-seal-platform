import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { isVARole } from "@/lib/vaAuth";
import { isUuid, sameOrigin, vaTransitionErrorResponse } from "@/lib/va/taskTransitionErrors";

export const dynamic = "force-dynamic";

const ACTIONS = new Set(["accept", "progress", "submit_review"]);

// VA-side work transitions on an assigned task: accept, report progress and
// submit for supervisor review (optionally with a document on the same Matter).
// Ownership, state, evidence scope and the audit event are enforced atomically
// by public.va_task_work.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "Same-origin request required" }, { status: 403 });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isVARole(await resolveServerRole(user))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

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
  const evidence = body.evidence_file_id ?? null;
  if (evidence !== null && !isUuid(evidence)) {
    return NextResponse.json({ error: "Evidence must be a document on this task's Matter" }, { status: 400 });
  }

  const { error } = await createAdminClient().rpc("va_task_work", {
    p_task: id, p_actor: user.id, p_action: action, p_note: note, p_evidence_file: evidence,
  });
  if (error) return vaTransitionErrorResponse(error);
  return NextResponse.json({ success: true });
}
