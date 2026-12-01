import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { resolveAlliancePartner, ALLIANCE_ACCOUNT_ROLES } from "@/lib/alliance/partnerContext";
import { loadPartnerPerformance } from "@/lib/alliance/performanceServer";

export const runtime = "nodejs";

// GET /api/alliance/me/performance — the signed-in partner's own performance only.
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!ALLIANCE_ACCOUNT_ROLES.has(await resolveServerRole(user))) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const admin = createAdminClient();
  try {
    const partner = await resolveAlliancePartner(user.id, admin);
    if (!partner?.profile_id) return NextResponse.json({ error: "PROFILE_NOT_FOUND" }, { status: 404 });
    return NextResponse.json({ performance: await loadPartnerPerformance(admin, partner.profile_id) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "PERFORMANCE_UNAVAILABLE" }, { status: 503 });
  }
}
