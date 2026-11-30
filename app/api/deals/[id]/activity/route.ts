import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";
import { resolveCanonicalMatterId } from "@/lib/activity";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const access = await requireOperatorApiAccess();
  if (!access.ok) return access.response;
  try {
    const { id } = await params;
    const supabase = createAdminClient();

    // activity_logs.deal_id is the canonical deals.id UUID. Accept either the
    // UUID or the readable Matter reference and query by the canonical UUID.
    const canonical = await resolveCanonicalMatterId(id, { client: supabase });
    if (canonical === "error") {
      return NextResponse.json({ activity: [], error: "ACTIVITY_READ_FAILED" }, { status: 503 });
    }
    if (!canonical) return NextResponse.json({ activity: [] });

    const { data, error } = await supabase
      .from("activity_logs")
      .select("*")
      .eq("deal_id", canonical)
      .order("created_at", { ascending: false })
      .limit(200);

    if (error) {
      console.error("[activity] read failed:", { category: "activity_read_failed" });
      return NextResponse.json({ activity: [], error: "ACTIVITY_READ_FAILED" }, { status: 503 });
    }

    return NextResponse.json({ activity: data ?? [] });
  } catch (err) {
    console.error("[activity] route error:", err);
    return NextResponse.json({ activity: [] });
  }
}
