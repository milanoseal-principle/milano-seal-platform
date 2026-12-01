import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { NextResponse } from "next/server";
import { isVARole, isVASupervisorRole } from "@/lib/vaAuth";
import { resolveServerRole } from "@/lib/auth/server-role";

export const dynamic = "force-dynamic";

// Advisory inactivity window, not a statutory deadline or automatic escalation policy.
const STAGNATION_HOURS = 48;
const ACTIVE_STATUSES = ["pending", "in_progress", "review", "escalated"];

function countValue(result: { count: number | null; error: unknown }): number | null {
  return !result.error && typeof result.count === "number" && Number.isSafeInteger(result.count) && result.count >= 0
    ? result.count : null;
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = await resolveServerRole(user);
  if (!isVARole(role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const scope = new URL(request.url).searchParams.get("scope");
  if (scope !== null && scope !== "supervision") return NextResponse.json({ error: "Invalid task scope" }, { status: 400 });
  if (scope === "supervision" && !isVASupervisorRole(role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  try {
    const admin = createAdminClient();
    const now = new Date();
    const observedAt = now.toISOString();
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    const countTasks = () => admin.from("va_tasks").select("id", { count: "exact", head: true });
    const completedToday = () => countTasks().eq("status", "completed")
      .gte("completed_at", start.toISOString()).lt("completed_at", end.toISOString()).lte("completed_at", observedAt);

    if (scope === "supervision") {
      const cutoff = new Date(now.getTime() - STAGNATION_HOURS * 3_600_000).toISOString();
      const active = () => countTasks().in("status", ACTIVE_STATUSES);
      const results = await Promise.all([
        ...ACTIVE_STATUSES.map((status) => countTasks().eq("status", status)),
        active().lt("due_at", observedAt),
        active().lte("updated_at", cutoff),
        completedToday(),
      ]);
      const [pending, inProgress, review, escalated, overdue, stagnant, completed] = results.map(countValue);
      if ([pending, inProgress, review, escalated, overdue, stagnant, completed].some((value) => value === null)) {
        return NextResponse.json({ error: "VA_TASK_STORE_UNAVAILABLE", report: null }, { status: 503 });
      }
      // Recheck current supervisor authority before returning cross-worker aggregates.
      if (!isVASupervisorRole(await resolveServerRole(user))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      return NextResponse.json({ report: {
        observed_at: observedAt, completion_date_utc: start.toISOString().slice(0, 10),
        stagnation_hours: STAGNATION_HOURS, pending, in_progress: inProgress,
        review, escalated, overdue, stagnant, completed_today: completed,
      } });
    }

    const [queue, completion] = await Promise.all([
      admin.from("va_tasks")
        .select("id, matter_id, task_type, status, urgency, assigned_to, due_at, created_at, completed_at, escalated_at, notes_public, next_action")
        .eq("assigned_to", user.id)
        .neq("status", "completed")
        .neq("status", "cancelled")
        .order("urgency", { ascending: false })
        .order("due_at", { ascending: true, nullsFirst: false }),
      completedToday().eq("assigned_to", user.id),
    ]);
    if (queue.error) return NextResponse.json({ error: "VA_TASK_STORE_UNAVAILABLE", tasks: null }, { status: 503 });
    return NextResponse.json({
      tasks: queue.data ?? [],
      completed_today: countValue(completion),
      completion_date_utc: start.toISOString().slice(0, 10),
    });
  } catch {
    return NextResponse.json({ error: "VA_TASK_STORE_UNAVAILABLE", tasks: null }, { status: 503 });
  }
}
