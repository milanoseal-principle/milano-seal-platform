import "server-only";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { readFinancialPortfolio } from "./readPortfolio";

const ROLES = new Set(["founder", "founder_admin", "admin", "finance", "finance_operator"]);

export async function loadFinancialPortfolio() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user || !ROLES.has(await resolveServerRole(user))) return null;
  const outcome = await readFinancialPortfolio(createAdminClient());
  if (!outcome.ok) {
    console.error("[financial-portfolio] snapshot unavailable", { category: outcome.reason });
    return null;
  }
  return outcome.snapshot;
}
