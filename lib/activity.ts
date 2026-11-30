import { createAdminClient } from "@/lib/supabase/admin";

export type ActivityAction =
  | "created"
  | "stage_advanced"
  | "scheduled"
  | "executed"
  | "apostille"
  | "shipped"
  | "completed"
  | "lost"
  | "payment_confirmed"
  | "payment_updated"
  | "assignee_changed"
  | "note_added"
  | "tracking_added"
  | "follow_up_sent"
  | "system";

export interface ActivityEntry {
  /**
   * Canonical Matter identity. `activity_logs.deal_id` is a UUID foreign key
   * to `deals.id`. A human-readable Matter reference (MS-YYYY-NNNN, stored in
   * `deals.deal_id`) is accepted for compatibility and resolved to the
   * canonical UUID before the write; it is never written into the UUID column.
   */
  deal_id: string | null;
  actor?: string | null;
  action: ActivityAction | string;
  detail?: string | null;
  meta?: Record<string, unknown> | null;
}

export type ActivityCorrelation =
  | "canonical_uuid"
  | "resolved_reference"
  | "unlinked"
  | "unresolved_reference";

export type ActivityWriteResult =
  | { ok: true; dealUuid: string | null; correlation: ActivityCorrelation }
  | {
      ok: false;
      reason:
        | "reference_unresolved"
        | "reference_lookup_failed"
        | "insert_failed"
        | "unexpected";
      dealUuid: string | null;
      correlation: ActivityCorrelation;
    };

type ActivityClient = {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export interface ActivityDeps {
  client?: ActivityClient;
}

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isCanonicalMatterUuid(value: unknown): value is string {
  return typeof value === "string" && CANONICAL_UUID.test(value);
}

function referenceFrom(entry: ActivityEntry): string | null {
  const raw = typeof entry.deal_id === "string" ? entry.deal_id.trim() : "";
  if (raw && !CANONICAL_UUID.test(raw)) return raw;
  const metaRef = entry.meta?.matter_reference;
  return typeof metaRef === "string" && metaRef.trim() ? metaRef.trim() : null;
}

/**
 * Durable activity write with canonical Matter correlation.
 *
 * Never throws (activity is an audit side effect of an already-committed
 * business transaction), but never fails silently either: every failure is
 * reported through `console.error` with a safe category and returned to the
 * caller. An event whose Matter reference cannot be resolved is still
 * recorded, explicitly flagged `meta.correlation.status = "unresolved"`, so
 * that it is visible as an unlinked anomaly instead of being lost.
 */
export async function logActivity(
  entry: ActivityEntry,
  deps: ActivityDeps = {},
): Promise<ActivityWriteResult> {
  let dealUuid: string | null = isCanonicalMatterUuid(entry.deal_id) ? entry.deal_id : null;
  let correlation: ActivityCorrelation = dealUuid ? "canonical_uuid" : "unlinked";
  let failure: Extract<ActivityWriteResult, { ok: false }>["reason"] | null = null;
  const meta: Record<string, unknown> = { ...(entry.meta ?? {}) };

  try {
    const supabase = deps.client ?? createAdminClient();
    const reference = referenceFrom(entry);
    if (reference && meta.matter_reference === undefined) meta.matter_reference = reference;

    if (!dealUuid && reference) {
      const { data, error } = await supabase
        .from("deals")
        .select("id")
        .eq("deal_id", reference)
        .maybeSingle();
      if (error) {
        failure = "reference_lookup_failed";
      } else if (isCanonicalMatterUuid((data as { id?: unknown } | null)?.id)) {
        dealUuid = (data as { id: string }).id;
        correlation = "resolved_reference";
      } else {
        failure = "reference_unresolved";
      }
      if (failure) {
        correlation = "unresolved_reference";
        meta.correlation = { status: "unresolved", reason: failure };
        console.error("[activity] canonical correlation unresolved", {
          category: failure,
          action: entry.action,
        });
      }
    }

    const { error } = await supabase.from("activity_logs").insert({
      deal_id: dealUuid,
      actor: entry.actor ?? "system",
      action: entry.action,
      detail: entry.detail ?? null,
      meta: Object.keys(meta).length ? meta : null,
    });
    if (error) {
      console.error("[activity] insert failed:", {
        category: "insert_failed",
        action: entry.action,
        message: error.message,
      });
      return { ok: false, reason: "insert_failed", dealUuid, correlation };
    }
    if (failure) return { ok: false, reason: failure, dealUuid, correlation };
    return { ok: true, dealUuid, correlation };
  } catch (err) {
    console.error("[activity] unexpected error:", {
      category: "unexpected",
      action: entry.action,
      message: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: "unexpected", dealUuid, correlation };
  }
}

/**
 * Resolves a Matter identifier (canonical deals.id UUID or readable
 * deals.deal_id reference) to the canonical UUID used by activity_logs.
 * Returns null when no Matter exists; "error" when the lookup failed.
 */
export async function resolveCanonicalMatterId(
  id: string,
  deps: ActivityDeps = {},
): Promise<string | null | "error"> {
  const value = id.trim();
  if (!value) return null;
  const supabase = deps.client ?? createAdminClient();
  const column = CANONICAL_UUID.test(value) ? "id" : "deal_id";
  const { data, error } = await supabase.from("deals").select("id").eq(column, value).maybeSingle();
  if (error) return "error";
  const uuid = (data as { id?: unknown } | null)?.id;
  return isCanonicalMatterUuid(uuid) ? uuid : null;
}

export async function getActivityForDeal(
  dealId: string,
  limit = 100,
  deps: ActivityDeps = {},
): Promise<
  Array<{
    id: string;
    deal_id: string | null;
    actor: string | null;
    action: string;
    detail: string | null;
    meta: Record<string, unknown> | null;
    created_at: string;
  }>
> {
  try {
    const supabase = deps.client ?? createAdminClient();
    const canonical = await resolveCanonicalMatterId(dealId, { client: supabase });
    if (canonical === "error") {
      console.error("[activity] read failed:", { category: "matter_lookup_failed" });
      return [];
    }
    if (!canonical) return [];
    const { data, error } = await supabase
      .from("activity_logs")
      .select("*")
      .eq("deal_id", canonical)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) {
      console.error("[activity] read failed:", { category: "activity_read_failed" });
      return [];
    }
    return (data ?? []) as Awaited<ReturnType<typeof getActivityForDeal>>;
  } catch (err) {
    console.error("[activity] read error:", {
      category: "unexpected",
      message: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

export async function resolveActor(supabase: {
  auth: {
    getUser: () => Promise<{
      data: { user: { email?: string | null } | null };
    }>;
  };
}): Promise<string> {
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return user?.email ?? "admin";
  } catch {
    return "admin";
  }
}
