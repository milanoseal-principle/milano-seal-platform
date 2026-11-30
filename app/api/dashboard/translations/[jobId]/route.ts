import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { canPerformProtectedMatterTransition } from "@/lib/auth/protectedMatterTransitions";
import { transitionTranslationSchema, translationRefusal } from "@/lib/translation/jobs";

export const runtime = "nodejs";

// POST /api/dashboard/translations/[jobId] — assign, submit, QC pass/fail or cancel one job.
// The database refuses stale views, broken lineage and self-QC; the actor is always the session.
export async function POST(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  }
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!canPerformProtectedMatterTransition(await resolveServerRole(user))) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { jobId } = await params;
  if (!z.string().uuid().safeParse(jobId).success) return NextResponse.json({ error: "INVALID_JOB_ID" }, { status: 400 });
  const parsed = transitionTranslationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "TRANSLATION_REQUEST_INVALID", fields: parsed.error.issues.map((i) => i.path.join(".")) }, { status: 422 });
  const input = parsed.data;
  const { data, error } = await createAdminClient().rpc("transition_matter_translation", {
    p_job: jobId, p_actor: user.id, p_action: input.action, p_expected_status: input.expected_status,
    p_translator_reference: input.translator_reference ?? null, p_translated_version: input.translated_version_id ?? null,
    p_reason: input.reason ?? null,
  });
  if (error || !data) {
    const refusal = translationRefusal(error);
    return NextResponse.json({ error: refusal.code }, { status: refusal.status });
  }
  return NextResponse.json(data);
}
