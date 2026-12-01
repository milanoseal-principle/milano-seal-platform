import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { canPerformProtectedMatterTransition } from "@/lib/auth/protectedMatterTransitions";
import { isFounderAdmin } from "@/lib/security/access-control";

export const runtime = "nodejs";

const bodySchema = z.object({
  basis: z.enum(["PHYSICAL_DELIVERY", "DIGITAL_RELEASE"]),
  reason: z.string().trim().min(10).max(1000),
}).strict();

async function session() {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 }) } as const;
  return { user, role: await resolveServerRole(user) } as const;
}

// GET /api/dashboard/matters/[id]/closure — closure readiness (blocker codes only) and any recorded closure.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await session();
  if ("error" in auth) return auth.error;
  if (!canPerformProtectedMatterTransition(auth.role)) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "INVALID_MATTER_ID" }, { status: 400 });
  const basis = new URL(request.url).searchParams.get("basis") ?? "PHYSICAL_DELIVERY";
  if (!["PHYSICAL_DELIVERY", "DIGITAL_RELEASE"].includes(basis)) return NextResponse.json({ error: "CLOSURE_BASIS_INVALID" }, { status: 422 });
  const admin = createAdminClient();
  const [blockers, closure] = await Promise.all([
    admin.rpc("matter_closure_blockers", { p_matter: id, p_basis: basis }),
    admin.from("matter_closures").select("closed_at,basis,custody_hash").eq("matter_id", id).maybeSingle(),
  ]);
  if (blockers.error || closure.error) return NextResponse.json({ error: "CLOSURE_UNAVAILABLE" }, { status: 503 });
  return NextResponse.json({ matter_id: id, basis, blockers: blockers.data ?? [], ready: (blockers.data ?? []).length === 0, closure: closure.data },
    { headers: { "Cache-Control": "no-store" } });
}

// POST /api/dashboard/matters/[id]/closure — governed, exactly-once closure (founder authority).
// close_matter_governed re-checks every obligation and the founder role in the database.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (request.headers.get("origin") !== new URL(request.url).origin || request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "SAME_ORIGIN_REQUIRED" }, { status: 403 });
  }
  const auth = await session();
  if ("error" in auth) return auth.error;
  if (!isFounderAdmin(auth.role)) return NextResponse.json({ error: "FOUNDER_CLOSURE_AUTHORITY_REQUIRED" }, { status: 403 });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "INVALID_MATTER_ID" }, { status: 400 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "CLOSURE_REQUEST_INVALID", fields: parsed.error.issues.map((i) => i.path.join(".")) }, { status: 422 });
  const { data, error } = await createAdminClient().rpc("close_matter_governed", {
    p_actor: auth.user.id, p_matter: id, p_basis: parsed.data.basis, p_reason: parsed.data.reason,
  });
  if (error) {
    if (error.message === "MATTER_CLOSURE_BLOCKED") {
      return NextResponse.json({ error: "MATTER_CLOSURE_BLOCKED", blockers: String(error.details ?? "").split(",").filter(Boolean) }, { status: 409 });
    }
    if (error.message === "MATTER_NOT_FOUND") return NextResponse.json({ error: "MATTER_NOT_FOUND" }, { status: 404 });
    if (error.code === "42501") return NextResponse.json({ error: "FOUNDER_CLOSURE_AUTHORITY_REQUIRED" }, { status: 403 });
    return NextResponse.json({ error: "CLOSURE_UNAVAILABLE" }, { status: 503 });
  }
  return NextResponse.json(data, { status: data?.duplicate ? 200 : 201 });
}
