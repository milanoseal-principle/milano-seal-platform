import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { canPerformProtectedMatterTransition } from "@/lib/auth/protectedMatterTransitions";
import { maskIdentifier, stripWhitespace, validateCodiceFiscale } from "@/lib/identifiers/codiceFiscale";
import { validateIdentifierExactMatch } from "@/lib/safety/identifier-lock";
import { recordSecurityEvent } from "@/lib/security/security-events";

export const runtime = "nodejs";

const evidenceReference = z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9:_/.-]*$/);
const bodySchema = z.object({
  identifier_type: z.literal("codice_fiscale"),
  // Value as shown on the source document (e.g. the tax card) and as printed on the final packet.
  source_value: z.string().min(1).max(64),
  final_value: z.string().min(1).max(64),
  evidence_reference: evidenceReference,
  reason: z.string().trim().min(10).max(500),
}).strict();

// POST /api/dashboard/matters/[id]/identifier-lock — record the exact-match codice fiscale lock that
// the existing Italy release gate requires. Structural validation and a character-for-character
// comparison of the source value with the final-packet value; a mismatch is recorded as a mismatch
// (release stays blocked). Identifier values are never returned, logged or placed in audit
// metadata: responses carry a mask and audit carries a SHA-256 of the value.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  }
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const role = await resolveServerRole(user);
  if (!canPerformProtectedMatterTransition(role)) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "INVALID_MATTER_ID" }, { status: 400 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "IDENTIFIER_LOCK_REQUEST_INVALID", fields: parsed.error.issues.map((i) => i.path.join(".")) }, { status: 422 });
  }
  const input = parsed.data;
  for (const field of ["source_value", "final_value"] as const) {
    const check = validateCodiceFiscale(input[field]);
    if (!check.valid) return NextResponse.json({ error: "CODICE_FISCALE_FORMAT_INVALID", field, reason: check.reason }, { status: 422 });
  }

  const admin = createAdminClient();
  const { data: matter, error: matterError } = await admin.from("deals").select("id").eq("id", id).maybeSingle();
  if (matterError) return NextResponse.json({ error: "MATTER_UNAVAILABLE" }, { status: 503 });
  if (!matter) return NextResponse.json({ error: "MATTER_NOT_FOUND" }, { status: 404 });

  const source = stripWhitespace(input.source_value);
  const final = stripWhitespace(input.final_value);
  const comparison = validateIdentifierExactMatch(source, final);
  const valueHash = createHash("sha256").update(final).digest("hex");
  const now = new Date().toISOString();

  // Retire any active lock first. Its match_status is retired too, so a superseded confirmation can
  // never satisfy the release gate (which reads match_status) after a later mismatch.
  const retired = await admin.from("identifier_locks")
    .update({ status: "superseded", match_status: "superseded" })
    .eq("matter_id", id).eq("field_id", "codice_fiscale").neq("status", "superseded")
    .select("id");
  if (retired.error) return NextResponse.json({ error: "IDENTIFIER_LOCK_UNAVAILABLE" }, { status: 503 });

  const { data: lock, error: lockError } = await admin.from("identifier_locks").insert({
    matter_id: id, identifier_type: "codice_fiscale", field_id: "codice_fiscale", field_label: "Codice fiscale",
    field_category: "tax_identifier", source_value: source, final_value: final, locked_value: final,
    match_status: comparison.matched ? "exact_match" : "mismatch", mismatch_reason: comparison.matched ? null : String(comparison.mismatchReason ?? "Values do not match exactly.").split(":")[0],
    status: comparison.matched ? "confirmed" : "mismatch", locked_by: user.id, confirmed_by: user.id, locked_at: now,
    metadata: { evidence_reference: input.evidence_reference, reason: input.reason, recorded_via: "dashboard_identifier_lock" },
  }).select("id").single();
  if (lockError || !lock) {
    return NextResponse.json({ error: lockError?.code === "23505" ? "STALE_IDENTIFIER_LOCK" : "IDENTIFIER_LOCK_UNAVAILABLE" }, { status: lockError?.code === "23505" ? 409 : 503 });
  }

  await admin.from("identifier_confirmation_events").insert({
    matter_id: id, identifier_lock_id: lock.id, field_id: "codice_fiscale",
    event_type: comparison.matched ? "IDENTIFIER_COMPARE_PASSED" : "IDENTIFIER_COMPARE_FAILED",
    confirmation_status: comparison.matched ? "exact_match" : "mismatch", confirmed_value: null,
    confirmed_by: user.id, confirmed_by_role: role, confirmation_source: "operator",
    metadata: { value_sha256: valueHash, evidence_reference: input.evidence_reference, superseded_locks: (retired.data ?? []).length },
  });

  if (!comparison.matched) {
    await recordSecurityEvent({
      event_name: "IDENTIFIER_MISMATCH_BLOCKED", severity: "high", actor: user.id, matter_id: id,
      route: "/api/dashboard/matters/[id]/identifier-lock", client_safe: false,
      metadata: { reason: "codice_fiscale_source_final_mismatch" },
    });
    return NextResponse.json({ ok: false, match_status: "mismatch", masked_final_value: maskIdentifier(final), release_blocked: true }, { status: 409 });
  }
  return NextResponse.json({ ok: true, match_status: "exact_match", masked_final_value: maskIdentifier(final), superseded: (retired.data ?? []).length }, { status: 201 });
}
