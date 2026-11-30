import { NextRequest, NextResponse } from "next/server";
import { persistEligibilityCheck } from "@/lib/alliance/operatorEligibilityGate";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

// POST /api/admin/operators/[id]/eligibility — force re-evaluate routing eligibility
export async function POST(_req: NextRequest, { params }: Params) {
  // In-route guard: the proxy checks disabled accounts but not banned ones.
  const access = await requireOperatorApiAccess();
  if (!access.ok) return access.response;
  const { id } = await params;

  try {
    const result = await persistEligibilityCheck(id);
    return NextResponse.json({ operator_id: id, ...result });
  } catch (err) {
    console.error("[operators] eligibility evaluation failed", {
      category: "eligibility_evaluation_failed",
      message: err instanceof Error ? err.message.slice(0, 200) : "unknown",
    });
    return NextResponse.json({ error: "ELIGIBILITY_EVALUATION_UNAVAILABLE" }, { status: 503 });
  }
}
