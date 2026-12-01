import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { canPerformProtectedMatterTransition } from "@/lib/auth/protectedMatterTransitions";

export const runtime = "nodejs";

const bodySchema = z.object({ submission_version_id: z.string().uuid(), reason: z.string().trim().min(10).max(1000) }).strict();

// POST /api/dashboard/matters/[id]/authority-submission — record the governed submission of an
// in-person / mobile apostille packet to the authority (in_execution -> apostille_processing).
// record_authority_submission re-checks the role and every evidence requirement in the database.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  }
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!canPerformProtectedMatterTransition(await resolveServerRole(user))) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "INVALID_MATTER_ID" }, { status: 400 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "SUBMISSION_REQUEST_INVALID" }, { status: 422 });
  const { data, error } = await createAdminClient().rpc("record_authority_submission", {
    p_actor: user.id, p_matter: id, p_submission_version: parsed.data.submission_version_id, p_reason: parsed.data.reason,
  });
  if (error) {
    const code = String(error.message ?? "").match(/^[A-Z][A-Z0-9_]{3,80}$/)?.[0];
    if (error.code === "42501") return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
    if (code === "MATTER_NOT_FOUND") return NextResponse.json({ error: code }, { status: 404 });
    if (code) return NextResponse.json({ error: code }, { status: 409 });
    return NextResponse.json({ error: "AUTHORITY_SUBMISSION_UNAVAILABLE" }, { status: 503 });
  }
  return NextResponse.json(data, { status: data?.duplicate ? 200 : 201 });
}
