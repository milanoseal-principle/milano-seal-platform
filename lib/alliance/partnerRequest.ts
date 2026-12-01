import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { resolveAlliancePartner, ALLIANCE_ACCOUNT_ROLES } from "@/lib/alliance/partnerContext";

/** Signed-in Alliance partner bound to an operator profile, or the refusal response. */
export async function requireAllianceAssignmentAccess() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  if (!ALLIANCE_ACCOUNT_ROLES.has(await resolveServerRole(user))) {
    return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) } as const;
  }
  const admin = createAdminClient();
  try {
    const partner = await resolveAlliancePartner(user.id, admin);
    if (!partner?.profile_id) return { error: NextResponse.json({ error: "ASSIGNMENT_NOT_FOUND" }, { status: 404 }) } as const;
    return { admin, profileId: partner.profile_id, userId: user.id } as const;
  } catch {
    return { error: NextResponse.json({ error: "ALLIANCE_IDENTITY_UNAVAILABLE" }, { status: 503 }) } as const;
  }
}
