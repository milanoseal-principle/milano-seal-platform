import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { canPerformProtectedMatterTransition } from "@/lib/auth/protectedMatterTransitions";
import { openTranslationSchema, translationRefusal } from "@/lib/translation/jobs";

export const runtime = "nodejs";

const JOB_FIELDS =
  "id,source_version_id,source_sha256,source_language,target_language,translation_type,requirement_basis,requirement_rule_id,status,translator_reference,translated_version_id,translated_sha256,submitted_at,qc_at,qc_reason,created_at,updated_at";

async function operator() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) };
  if (!canPerformProtectedMatterTransition(await resolveServerRole(user))) {
    return { error: NextResponse.json({ error: "FORBIDDEN" }, { status: 403 }) };
  }
  return { user };
}

// GET /api/dashboard/matters/[id]/translations — translation jobs and readiness for one Matter.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await operator();
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "INVALID_MATTER_ID" }, { status: 400 });
  const admin = createAdminClient();
  const [jobs, readiness] = await Promise.all([
    admin.from("matter_translation_jobs").select(JOB_FIELDS).eq("matter_id", id).order("created_at", { ascending: true }),
    admin.rpc("matter_translation_readiness", { p_matter: id }),
  ]);
  if (jobs.error || readiness.error) return NextResponse.json({ error: "TRANSLATION_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json({ jobs: jobs.data ?? [], readiness: readiness.data }, { headers: { "Cache-Control": "no-store" } });
}

// POST /api/dashboard/matters/[id]/translations — open a translation job for an exact source version.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  }
  const auth = await operator();
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "INVALID_MATTER_ID" }, { status: 400 });
  const parsed = openTranslationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "TRANSLATION_REQUEST_INVALID", fields: parsed.error.issues.map((i) => i.path.join(".")) }, { status: 422 });
  const input = parsed.data;
  const { data, error } = await createAdminClient().rpc("open_matter_translation", {
    p_actor: auth.user.id, p_matter: id, p_source_version: input.source_version_id, p_source_language: input.source_language,
    p_target_language: input.target_language, p_translation_type: input.translation_type,
    p_requirement_basis: input.requirement_basis, p_requirement_rule: input.requirement_rule_id,
  });
  if (error || !data) {
    const refusal = translationRefusal(error);
    return NextResponse.json({ error: refusal.code }, { status: refusal.status });
  }
  return NextResponse.json(data, { status: data.duplicate ? 200 : 201 });
}
