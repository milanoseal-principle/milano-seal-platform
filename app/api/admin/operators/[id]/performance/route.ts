import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";
import { loadPartnerPerformance } from "@/lib/alliance/performanceServer";

export const runtime = "nodejs";

// GET /api/admin/operators/[id]/performance — Alliance management view of one partner's performance,
// computed from persisted assignment records only (ACTUAL or UNKNOWN; no scores or estimates).
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireOperatorApiAccess();
  if (!access.ok) return access.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "OPERATOR_NOT_FOUND" }, { status: 404 });
  const admin = createAdminClient();
  const { data: profile } = await admin.from("operator_profiles").select("id").eq("id", id).maybeSingle();
  if (!profile) return NextResponse.json({ error: "OPERATOR_NOT_FOUND" }, { status: 404 });
  try {
    return NextResponse.json({ operator_id: id, performance: await loadPartnerPerformance(admin, id) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "PERFORMANCE_UNAVAILABLE" }, { status: 503 });
  }
}
