import type { createAdminClient } from "@/lib/supabase/admin";
import { projectMatterFinance } from "./projection";

export async function loadMatterFinance(admin: ReturnType<typeof createAdminClient>, row: Record<string, unknown>) {
  if (!row.quote_approved_at || typeof row.id !== "string") return null;
  const { data, error } = await admin.from("wise_provider_settlement_evidence")
    .select("payment_reference,gross_amount,net_amount,fee_amount,currency,confirmation_result")
    .eq("deal_id", row.id).not("confirmed_at", "is", null);
  if (error) return null;
  return projectMatterFinance(row, data ?? []);
}
