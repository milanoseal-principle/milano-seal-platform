import "server-only";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveServerRole } from "@/lib/auth/server-role";
import { projectMatterFinance } from "./projection";
import { summarizeFinancialPortfolio } from "./portfolio";

const ROLES = new Set(["founder", "founder_admin", "admin", "finance", "finance_operator"]);
const PAGE_SIZE = 100;
type MatterInput = Parameters<typeof summarizeFinancialPortfolio>[0][number];

export async function loadFinancialPortfolio() {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user || !ROLES.has(await resolveServerRole(user))) return null;
  const admin = createAdminClient();
  const matters: MatterInput[] = [];
  let cursor: string | undefined;
  while (true) {
    let query = admin.from("deals")
      .select("id,deal_id,currency,quote_approved_at,final_total,invoice_retainer,invoice_balance,amount_due,amount_paid,payment_confirmed,payment_status,payment_settlement_status,wise_reference,balance_paid_at,balance_amount_received,balance_payment_status")
      .not("quote_approved_at", "is", null).order("id").limit(PAGE_SIZE);
    if (cursor) query = query.gt("id", cursor);
    const { data: rows, error } = await query;
    if (error) return null;
    if (!rows?.length) break;
    const ids = rows.map(row => row.id);
    const [settled, events] = await Promise.all([
      readPages(async after => {
        let request = admin.from("wise_provider_settlement_evidence")
          .select("id,deal_id,payment_reference,gross_amount,net_amount,fee_amount,currency,confirmation_result")
          .in("deal_id", ids).not("confirmed_at", "is", null).order("id").limit(PAGE_SIZE);
        if (after) request = request.gt("id", after);
        return request;
      }),
      readPages(async after => {
        let request = admin.from("matter_evidence_ledger").select("id,matter_id,event_type,metadata,new_value")
          .in("matter_id", ids).or("and(event_type.eq.canonical_quote_accepted,source.eq.client_quote_acceptance,actor_type.eq.client),source.eq.wise-final-balance-invalidation")
          .order("id").limit(PAGE_SIZE);
        if (after) request = request.gt("id", after);
        return request;
      }),
    ]);
    if (!settled || !events) return null;
    for (const row of rows) {
      matters.push({
        row,
        finance: projectMatterFinance(row, settled.filter(item => item.deal_id === row.id)),
        evidence: events.filter(event => event.matter_id === row.id),
      });
    }
    cursor = rows[rows.length - 1].id;
  }
  return summarizeFinancialPortfolio(matters);
}

async function readPages<T extends { id: string }>(
  read: (cursor?: string) => Promise<{ data: T[] | null; error: unknown }>,
): Promise<T[] | null> {
  const rows: T[] = [];
  let cursor: string | undefined;
  while (true) {
    const { data, error } = await read(cursor);
    if (error) return null;
    if (!data?.length) return rows;
    rows.push(...data);
    cursor = data[data.length - 1].id;
  }
}
