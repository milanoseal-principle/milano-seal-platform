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

export type AlliancePerformanceBoardRow = {
  id: string;
  name: string;
  firm: string | null;
  standing: string;
  territory: string[];
  commissionExpires: string | null;
  performance: ReturnType<typeof computePartnerPerformance>;
  openCorrections: number;
  recentEscalations: Array<{ at: string; note: string | null; matter: string | null }>;
};

/**
 * Management board: every partner profile with its recorded performance, open corrections and
 * recent escalations, computed from persisted rows only (one batched read per table).
 */
export async function loadAlliancePerformanceBoard(db: SupabaseClient): Promise<AlliancePerformanceBoardRow[]> {
  const profiles = await db.from("operator_profiles")
    .select("id,full_name,firm_name,onboarding_status,state,secondary_states,notary_commission_expires")
    .order("full_name").limit(500);
  if (profiles.error) throw new Error("PERFORMANCE_UNAVAILABLE");
  const ids = (profiles.data ?? []).map((p) => String(p.id));
  if (!ids.length) return [];
  const [assignments, events] = await Promise.all([
    db.from("operator_assignments").select("id,operator_id,assignment_status,correction_open,created_at,updated_at").in("operator_id", ids).limit(20000),
    db.from("operator_assignment_events").select("assignment_id,operator_id,event_type,actor_type,note,deal_id,created_at").in("operator_id", ids).order("created_at", { ascending: false }).limit(50000),
  ]);
  if (assignments.error || events.error) throw new Error("PERFORMANCE_UNAVAILABLE");
  const escalationMatters = [...new Set((events.data ?? []).filter((e) => e.event_type === "ESCALATION" && e.deal_id).map((e) => String(e.deal_id)))];
  const references = new Map<string, string>();
  if (escalationMatters.length) {
    const matters = await db.from("deals").select("id,deal_id").in("id", escalationMatters.slice(0, 500));
    for (const m of matters.data ?? []) references.set(String(m.id), String(m.deal_id ?? m.id));
  }
  return (profiles.data ?? []).map((p) => {
    const own = (assignments.data ?? []).filter((a) => a.operator_id === p.id);
    const ownEvents = (events.data ?? []).filter((e) => e.operator_id === p.id);
    return {
      id: String(p.id),
      name: String(p.full_name ?? "Partner"),
      firm: (p.firm_name as string | null) ?? null,
      standing: String(p.onboarding_status ?? "unknown"),
      territory: [p.state, ...((p.secondary_states as string[] | null) ?? [])].filter((v): v is string => typeof v === "string" && v.length > 0),
      commissionExpires: (p.notary_commission_expires as string | null) ?? null,
      performance: computePartnerPerformance(own as PerformanceAssignmentRow[], ownEvents as PerformanceEventRow[]),
      openCorrections: own.filter((a) => a.correction_open === true).length,
      recentEscalations: ownEvents.filter((e) => e.event_type === "ESCALATION").slice(0, 3).map((e) => ({
        at: String(e.created_at), note: (e.note as string | null) ?? null, matter: e.deal_id ? references.get(String(e.deal_id)) ?? null : null,
      })),
    };
  });
}
