import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { resolveServerRole } from "@/lib/auth/server-role";

// Account administration is limited to founders and administrators; govern_account re-checks the
// actor, privileged targets, self-changes and the last founder in the database.
export const ACCOUNT_GOVERNOR_ROLES = new Set(["founder", "founder_admin", "owner", "admin", "admin_operator", "ops_manager"]);

export const ACCOUNT_GOVERNANCE_ERRORS: Array<[string, number]> = [
  ["GOVERNANCE_FORBIDDEN", 403],
  ["PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER", 403],
  ["SELF_GOVERNANCE_FORBIDDEN", 403],
  ["LAST_FOUNDER_PROTECTED", 409],
  ["ACCOUNT_NOT_FOUND", 404],
  ["ACCOUNT_ROLE_NOT_GOVERNABLE", 422],
  ["ACCOUNT_GOVERNANCE_REASON_REQUIRED", 422],
];

export function accountGovernanceError(message: unknown) {
  // Exact token match: SELF_GOVERNANCE_FORBIDDEN must not be reported as GOVERNANCE_FORBIDDEN.
  const tokens = new Set(String(message ?? "").match(/[A-Z][A-Z_]+/g) ?? []);
  for (const [code, status] of ACCOUNT_GOVERNANCE_ERRORS) if (tokens.has(code)) return NextResponse.json({ error: code }, { status });
  return NextResponse.json({ error: "ACCOUNT_GOVERNANCE_UNAVAILABLE" }, { status: 503 });
}

export async function requireAccountGovernor() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, response: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) };
  const role = await resolveServerRole(user);
  if (!ACCOUNT_GOVERNOR_ROLES.has(role)) return { ok: false as const, response: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) };
  return { ok: true as const, userId: user.id, role };
}
