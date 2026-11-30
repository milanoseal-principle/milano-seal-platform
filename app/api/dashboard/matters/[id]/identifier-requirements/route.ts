import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { canPerformProtectedMatterTransition } from "@/lib/auth/protectedMatterTransitions";
import { evaluateIdentifierRequirement } from "@/lib/identifiers/requirements";

export const runtime = "nodejs";

const token = z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,60}$/);
const querySchema = z.object({
  identifier_type: token,
  document_family: token.optional(),
  transaction_type: token.optional(),
  receiving_authority: z.string().trim().max(200).optional(),
  intended_use: token.optional(),
  applicant_class: token.optional(),
}).strict();

// GET /api/dashboard/matters/[id]/identifier-requirements?identifier_type=codice_fiscale&...
// Operator view of the global identifier requirements authority for one Matter. Read-only:
// the destination comes from the Matter record, never from the caller, and the production
// release gate is reported as unchanged. The identifier value itself is never returned.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  if (!canPerformProtectedMatterTransition(await resolveServerRole(user))) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "INVALID_MATTER_ID" }, { status: 400 });
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "IDENTIFIER_QUERY_INVALID", fields: parsed.error.issues.map((i) => i.path.join(".")) }, { status: 422 });
  const admin = createAdminClient();
  const { data: matter, error } = await admin.from("deals").select("id,destination_country,origin_state").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: "MATTER_UNAVAILABLE" }, { status: 503 });
  if (!matter) return NextResponse.json({ error: "MATTER_NOT_FOUND" }, { status: 404 });
  const q = parsed.data;
  const decision = await evaluateIdentifierRequirement(admin, {
    destination: String(matter.destination_country ?? ""), identifierType: q.identifier_type,
    documentFamily: q.document_family, transactionType: q.transaction_type, receivingAuthority: q.receiving_authority,
    intendedUse: q.intended_use, applicantClass: q.applicant_class, originJurisdiction: matter.origin_state ?? null,
  });
  const lock = await admin.from("identifier_locks").select("match_status").eq("matter_id", id).eq("identifier_type", q.identifier_type).neq("status", "superseded").maybeSingle();
  return NextResponse.json({
    matter_id: id, identifier_type: q.identifier_type, decision,
    identifier_lock: lock.error ? "UNAVAILABLE" : (lock.data?.match_status ?? "NONE"),
    production_release_gate: "UNCHANGED",
  }, { headers: { "Cache-Control": "no-store" } });
}
