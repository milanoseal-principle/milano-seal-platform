import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAccountGovernor } from "@/lib/auth/accountGovernance";

export const runtime = "nodejs";

// GET /api/admin/accounts?q=&page= — account directory for founders and administrators: identity,
// role and status from service-role-controlled app_metadata only (no user_metadata, no tokens).
export async function GET(request: NextRequest) {
  const access = await requireAccountGovernor();
  if (!access.ok) return access.response;
  const url = new URL(request.url);
  const page = Math.max(1, Math.min(1000, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1));
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 120);
  const { data, error } = await createAdminClient().auth.admin.listUsers({ page, perPage: 100 });
  if (error) return NextResponse.json({ error: "ACCOUNTS_UNAVAILABLE" }, { status: 503 });
  const accounts = (data?.users ?? [])
    .filter((user) => !q || (user.email ?? "").toLowerCase().includes(q))
    .map((user) => {
      const bannedUntil = (user as { banned_until?: string | null }).banned_until ?? null;
      return {
        id: user.id,
        email: user.email ?? null,
        role: typeof user.app_metadata?.role === "string" ? user.app_metadata.role : null,
        disabled: user.app_metadata?.disabled === true,
        banned: Boolean(bannedUntil && Date.parse(bannedUntil) > Date.now()),
        last_sign_in_at: user.last_sign_in_at ?? null,
        created_at: user.created_at,
        self: user.id === access.userId,
      };
    });
  return NextResponse.json({ accounts, page, has_more: (data?.users?.length ?? 0) === 100 }, { headers: { "Cache-Control": "private, no-store" } });
}
