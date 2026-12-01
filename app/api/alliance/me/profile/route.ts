import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { resolveAlliancePartner, ALLIANCE_ACCOUNT_ROLES } from "@/lib/alliance/partnerContext";
import { sameOrigin } from "@/lib/va/taskTransitionErrors";

export const runtime = "nodejs";

const SELF_FIELDS = "id, full_name, firm_name, phone, city, region, state, secondary_states, onboarding_status, ron_capable, mobile_capable, apostille_runner_capable, courier_capable, notary_commission_expires";
const patchSchema = z.object({
  phone: z.string().trim().max(40).nullable().optional(),
  firm_name: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  region: z.string().trim().max(120).nullable().optional(),
}).strict();

async function partner() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  if (!ALLIANCE_ACCOUNT_ROLES.has(await resolveServerRole(user))) return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) } as const;
  const admin = createAdminClient();
  try {
    const bound = await resolveAlliancePartner(user.id, admin);
    if (!bound?.profile_id) return { error: NextResponse.json({ error: "PROFILE_NOT_FOUND" }, { status: 404 }) } as const;
    return { admin, profileId: bound.profile_id, userId: user.id } as const;
  } catch {
    return { error: NextResponse.json({ error: "ALLIANCE_IDENTITY_UNAVAILABLE" }, { status: 503 }) } as const;
  }
}

// GET /api/alliance/me/profile — the signed-in partner's own profile, coverage and commission
// currency (read-only for verification fields; no compliance internals or other partners).
export async function GET() {
  const context = await partner();
  if ("error" in context) return context.error;
  const { data, error } = await context.admin.from("operator_profiles").select(SELF_FIELDS).eq("id", context.profileId).maybeSingle();
  if (error || !data) return NextResponse.json({ error: "PROFILE_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json({ profile: data }, { headers: { "Cache-Control": "private, no-store" } });
}

// PATCH /api/alliance/me/profile — contact fields only; territory, commission, capabilities and
// verification stay administrator-controlled. Every change is appended to the change log.
export async function PATCH(request: NextRequest) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  const context = await partner();
  if ("error" in context) return context.error;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "PROFILE_FIELD_NOT_SELF_SERVICE" }, { status: 422 });
  const { data, error } = await context.admin.rpc("partner_update_profile", { p_profile: context.profileId, p_user: context.userId, p_changes: parsed.data });
  if (error || !data) return NextResponse.json({ error: "PROFILE_UPDATE_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json(data);
}
