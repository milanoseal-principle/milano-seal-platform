import type { createAdminClient } from "@/lib/supabase/admin";
import { projectMatterFinance } from "./projection";
import { summarizeFinancialPortfolio } from "./portfolio";

type Admin = ReturnType<typeof createAdminClient>;
type MatterInput = Parameters<typeof summarizeFinancialPortfolio>[0][number];
type Page<T> = { data: T[] | null; error: unknown };

export const PORTFOLIO_PAGE_SIZE = 100;
const MAX_PAGE_ATTEMPTS = 3;

const DEAL_COLUMNS = "id,deal_id,currency,quote_approved_at,final_total,invoice_retainer,invoice_balance,amount_due,amount_paid,payment_confirmed,payment_status,payment_settlement_status,wise_reference,balance_paid_at,balance_amount_received,balance_payment_status,updated_at";

type DealRow = Record<string, unknown> & { id: string; updated_at?: unknown };
type SettlementRow = {
  id: string; deal_id: string; payment_reference: string; gross_amount: unknown; net_amount: unknown;
  fee_amount: unknown; currency: string; confirmation_result: unknown;
};
type EvidenceRow = { id: string; matter_id: string; event_type: string; metadata: unknown; new_value: unknown };

export type PortfolioReadOutcome =
  | { ok: true; snapshot: ReturnType<typeof summarizeFinancialPortfolio>; retriedPages: number }
  | { ok: false; reason: "read_failed" | "concurrent_mutation" };

/**
 * Reads the founder financial portfolio from canonical deals, confirmed Wise
 * settlement evidence and the append-only evidence ledger.
 *
 * The three reads are separate PostgREST requests, not one transaction. Every
 * money-moving authority (settlement confirmation, final-balance settlement,
 * refund/reversal invalidation) updates the Matter row in the same database
 * transaction as its evidence, and the deals_updated_at trigger stamps every
 * row update. So after the dependent reads, each page's row versions are
 * re-read: if any Matter changed, that page is re-read from scratch. A page
 * that keeps changing fails the snapshot closed rather than reporting a
 * Matter as, e.g., both financially cleared and refunded.
 */
export async function readFinancialPortfolio(admin: Admin): Promise<PortfolioReadOutcome> {
  const matters: MatterInput[] = [];
  let cursor: string | undefined;
  let retriedPages = 0;
  while (true) {
    let page: MatterInput[] | null = null;
    let last: string | undefined;
    for (let attempt = 0; attempt < MAX_PAGE_ATTEMPTS && page === null; attempt++) {
      if (attempt > 0) retriedPages++;
      const result = await readPage(admin, cursor);
      if (result === "read_failed") return { ok: false, reason: "read_failed" };
      if (result === "empty") return { ok: true, snapshot: summarizeFinancialPortfolio(matters), retriedPages };
      if (result === "changed") continue;
      page = result.matters;
      last = result.last;
    }
    if (page === null) return { ok: false, reason: "concurrent_mutation" };
    matters.push(...page);
    cursor = last;
  }
}

async function readPage(admin: Admin, cursor: string | undefined):
  Promise<"read_failed" | "empty" | "changed" | { matters: MatterInput[]; last: string }> {
  let query = admin.from("deals").select(DEAL_COLUMNS)
    .not("quote_approved_at", "is", null).order("id").limit(PORTFOLIO_PAGE_SIZE);
  if (cursor) query = query.gt("id", cursor);
  const { data, error } = await (query as unknown as PromiseLike<Page<DealRow>>);
  if (error) return "read_failed";
  const rows = data ?? [];
  if (!rows.length) return "empty";
  const ids = rows.map(row => row.id);
  const [settled, events] = await Promise.all([
    readAll<SettlementRow>(after => {
      let request = admin.from("wise_provider_settlement_evidence")
        .select("id,deal_id,payment_reference,gross_amount,net_amount,fee_amount,currency,confirmation_result")
        .in("deal_id", ids).not("confirmed_at", "is", null).order("id").limit(PORTFOLIO_PAGE_SIZE);
      if (after) request = request.gt("id", after);
      return request as unknown as PromiseLike<Page<SettlementRow>>;
    }),
    readAll<EvidenceRow>(after => {
      let request = admin.from("matter_evidence_ledger").select("id,matter_id,event_type,metadata,new_value")
        .in("matter_id", ids)
        .or("and(event_type.eq.canonical_quote_accepted,source.eq.client_quote_acceptance,actor_type.eq.client),source.eq.wise-final-balance-invalidation")
        .order("id").limit(PORTFOLIO_PAGE_SIZE);
      if (after) request = request.gt("id", after);
      return request as unknown as PromiseLike<Page<EvidenceRow>>;
    }),
  ]);
  if (!settled || !events) return "read_failed";

  const recheck = await (admin.from("deals").select("id,updated_at").in("id", ids) as unknown as PromiseLike<Page<DealRow>>);
  if (recheck.error) return "read_failed";
  const versions = new Map((recheck.data ?? []).map(row => [row.id, String(row.updated_at ?? "")]));
  const moved = rows.some(row => versions.get(row.id) !== String(row.updated_at ?? ""));
  if (moved) return "changed";

  return {
    matters: rows.map(row => ({
      row,
      finance: projectMatterFinance(row, settled.filter(item => item.deal_id === row.id)),
      evidence: events.filter(event => event.matter_id === row.id),
    })),
    last: rows[rows.length - 1].id,
  };
}

async function readAll<T extends { id: string }>(read: (after?: string) => PromiseLike<Page<T>>): Promise<T[] | null> {
  const rows: T[] = [];
  let after: string | undefined;
  while (true) {
    const { data, error } = await read(after);
    if (error) return null;
    if (!data?.length) return rows;
    rows.push(...data);
    if (data.length < PORTFOLIO_PAGE_SIZE) return rows;
    after = data[data.length - 1].id;
  }
}
