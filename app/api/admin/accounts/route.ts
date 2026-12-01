import { NextResponse } from "next/server";
import { requireOperatorApiAccess } from "@/lib/auth/operatorApiAccess";
import { isUuid, sameOrigin } from "@/lib/va/taskTransitionErrors";
import { createAdminClient } from "@/lib/supabase/admin";
import { canReviewSignInAccounts } from "@/lib/auth/accountGovernanceRoles";

function rpcError(message: string) {
  const statuses: Record<string, number> = {
    ACCOUNT_GOVERNANCE_FORBIDDEN: 403,
    ACCOUNT_NOT_FOUND: 404,
    ACCOUNT_CHANGED: 409,
    LAST_FOUNDER: 409,
    INVALID_ACCOUNT_CHANGE: 400,
  };
  return NextResponse.json(
    { error: Object.hasOwn(statuses, message) ? message : "ACCOUNT_GOVERNANCE_UNAVAILABLE" },
    { status: Object.hasOwn(statuses, message) ? statuses[message] : 503 },
  );
}

async function authorize() {
  const access = await requireOperatorApiAccess();
  if (!access.ok) return access;
  if (!canReviewSignInAccounts(access.role)) {
    return { ok: false as const, response: rpcError("ACCOUNT_GOVERNANCE_FORBIDDEN") };
  }
  return access;
}

export async function GET(request: Request) {
  const access = await authorize();
  if (!access.ok) return access.response;

  const query = new URL(request.url).searchParams;
  const after = query.get("after");
  const account = query.get("account");
  if ((after !== null && !isUuid(after)) || (account !== null && !isUuid(account))) {
    return rpcError("INVALID_ACCOUNT_CHANGE");
  }

  const { data, error } = await createAdminClient().rpc("review_sign_in_accounts", {
    p_actor: access.userId,
    p_after: after,
    p_account: account,
  });
  if (error) return rpcError(error.message);
  return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return rpcError("ACCOUNT_GOVERNANCE_FORBIDDEN");
  const access = await authorize();
  if (!access.ok) return access.response;

  const body = await request.json().catch(() => null);
  if (!body || !isUuid(body.account) || typeof body.expectedRole !== "string" ||
      typeof body.expectedDisabled !== "boolean" || typeof body.disabled !== "boolean" ||
      typeof body.role !== "string" || typeof body.reason !== "string" ||
      !body.reason.trim() || body.reason.length > 500) {
    return rpcError("INVALID_ACCOUNT_CHANGE");
  }

  const { data, error } = await createAdminClient().rpc("govern_sign_in_account", {
    p_actor: access.userId,
    p_account: body.account,
    p_expected_role: body.expectedRole,
    p_expected_disabled: body.expectedDisabled,
    p_role: body.role,
    p_disabled: body.disabled,
    p_reason: body.reason,
  });
  if (error) return rpcError(error.message);
  return NextResponse.json(data);
}
