import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { canPerformProtectedMatterTransition } from "@/lib/auth/protectedMatterTransitions";
import { canTransition, normalizeMatterStatus } from "@/lib/stateMachine";
import { evaluateExecutionGate } from "@/lib/scheduling/complimentarySchedulingGate";
import { validateExecutionTruth } from "@/lib/matter/executionTruth";
import { logActivity } from "@/lib/activity";
import { institutionalRouteRefusal } from "@/lib/institutional/executionGate";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const ssr = await createClient();
    const {
      data: { user },
    } = await ssr.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
    }

    const role = await resolveServerRole(user);
    if (!canPerformProtectedMatterTransition(role)) {
      return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
    }

    const supabase = createAdminClient();
    const baseQuery = supabase.from("deals").select("*");
    const { data: deal, error: fetchError } = UUID_RE.test(id)
      ? await baseQuery.or(`id.eq.${id},deal_id.eq.${id}`).maybeSingle()
      : await baseQuery.eq("deal_id", id).maybeSingle();

    if (fetchError || !deal) {
      return NextResponse.json({ error: "Deal not found" }, { status: 404 });
    }

    const currentStatus = String(deal.deal_status ?? deal.status ?? "");
    const normalizedCurrent = normalizeMatterStatus(currentStatus);
    if (
      normalizedCurrent !== "scheduled" ||
      !canTransition(currentStatus, "in_execution")
    ) {
      return NextResponse.json(
        {
          error: "INVALID_STATE_TRANSITION",
          message: `Matter cannot transition from ${currentStatus || "unknown"} to in_execution.`,
          current_status: currentStatus || null,
          required_status: "scheduled",
        },
        { status: 409 },
      );
    }

    const executionTruth = deal.execution_truth;
    const executionValidation =
      executionTruth && typeof executionTruth === "object"
        ? validateExecutionTruth(executionTruth)
        : {
            valid: false,
            reviewRequired: true,
            errors: ["EXECUTION_TRUTH_MISSING"],
          };

    if (!executionValidation.valid || executionValidation.reviewRequired) {
      return NextResponse.json(
        {
          error: "EXECUTION_REVIEW_REQUIRED",
          message:
            "Execution requirements must be fully resolved before execution can begin.",
          remaining: executionValidation.errors,
        },
        { status: 409 },
      );
    }

    const executionGate = evaluateExecutionGate(deal);
    if (!executionGate.schedulingEligible) {
      return NextResponse.json(
        {
          error: "PAYMENT_REQUIRED",
          paymentRequirementSatisfied:
            executionGate.paymentRequirementSatisfied,
          paymentRequirementMethod: executionGate.paymentRequirementMethod,
          message:
            "Verified settlement or integrity-matched server-side Wise provider evidence is required before execution can begin.",
        },
        { status: 402 },
      );
    }

    // Institutional documents: an unverified or lapsed route approval blocks progression. This only
    // adds a refusal after the checks above; it never satisfies the payment requirement.
    const institutionalRefusal = await institutionalRouteRefusal(supabase, String(deal.id));
    if (institutionalRefusal) return institutionalRefusal;

    const body = await req.json().catch(() => ({}));
    const now = new Date().toISOString();
    const executionDate =
      typeof body.execution_date === "string" && body.execution_date.trim()
        ? body.execution_date
        : now;

    const canonicalUpdate = {
      status: "in_execution",
      deal_status: "in_execution",
      executed_at: now,
      last_activity: now,
    };
    const updateExecution = (values: Record<string, string>) => {
      const query = supabase.from("deals").update(values).eq("id", deal.id).eq("status", deal.status);
      return (deal.deal_status == null
        ? query.is("deal_status", null)
        : query.eq("deal_status", deal.deal_status))
        .select()
        .maybeSingle();
    };

    // Fresh canonical schemas only store executed_at. Older hosted schemas
    // also accept execution_date and execution_at. Retry only a schema-cache
    // rejection of those optional columns, keeping the transition fence.
    let result = await updateExecution({
      ...canonicalUpdate,
      execution_date: executionDate,
      execution_at: now,
    });
    if (result.error?.code === "PGRST204" && /'(execution_date|execution_at)' column/.test(result.error.message)) {
      result = await updateExecution(canonicalUpdate);
    }
    const { data: updated, error: updateError } = result;

    if (updateError || !updated) {
      return NextResponse.json(
        {
          error: "STALE_MATTER_STATE",
          message:
            "The Matter changed before execution began. Refresh and retry; no execution state was fabricated.",
        },
        { status: 409 },
      );
    }

    void logActivity({
      deal_id: (updated.deal_id as string) ?? id,
      actor: user.email ?? user.id,
      action: "executed",
      detail: "Execution started",
      meta: {
        executed_at: now,
        payment_requirement_method: executionGate.paymentRequirementMethod,
        canonical_status: "in_execution",
      },
    }).catch((error) =>
      console.error("[activity] execution log failed:", error),
    );

    return NextResponse.json({ success: true, deal: updated });
  } catch {
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
