import { getSLASummary } from "@/lib/slaEngine";
import { NextResponse } from "next/server";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";

export const runtime = "nodejs";

export async function GET() {
  // In-route guard: the proxy checks disabled accounts but not banned ones.
  const access = await requireOperatorApiAccess();
  if (!access.ok) return access.response;
  const summary = await getSLASummary();
  return NextResponse.json(summary);
}
