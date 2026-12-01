import type { SupabaseClient } from "@supabase/supabase-js";
import { computePartnerPerformance, type PerformanceAssignmentRow, type PerformanceEventRow } from "./performance";

/** Loads one partner's persisted assignments and events and computes ACTUAL/UNKNOWN performance. */
export async function loadPartnerPerformance(db: SupabaseClient, operatorId: string) {
  const [assignments, events] = await Promise.all([
    db.from("operator_assignments").select("id,assignment_status,created_at,updated_at").eq("operator_id", operatorId).limit(5000),
    db.from("operator_assignment_events").select("assignment_id,event_type,actor_type").eq("operator_id", operatorId).limit(20000),
  ]);
  if (assignments.error || events.error) throw new Error("PERFORMANCE_UNAVAILABLE");
  return computePartnerPerformance((assignments.data ?? []) as PerformanceAssignmentRow[], (events.data ?? []) as PerformanceEventRow[]);
}
