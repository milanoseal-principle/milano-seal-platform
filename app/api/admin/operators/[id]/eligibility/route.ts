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
    const message = err instanceof Error ? err.message : "Evaluation failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
