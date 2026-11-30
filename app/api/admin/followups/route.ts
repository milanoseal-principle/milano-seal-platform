import { runFollowups } from "@/lib/followupEngine";
import { NextResponse } from "next/server";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";

export const runtime = "nodejs";

export async function GET() {
  // In-route guard: the proxy checks disabled accounts but not banned ones.
  const access = await requireOperatorApiAccess();
  if (!access.ok) return access.response;
  const results = await runFollowups();
  return NextResponse.json({
    ran: results.length,
    sent: results.filter((r) => r.sent).length,
    results,
  });
}
