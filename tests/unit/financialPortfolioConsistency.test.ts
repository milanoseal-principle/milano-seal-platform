import assert from "node:assert/strict";
import test from "node:test";

import { readFinancialPortfolio } from "@/lib/financial/readPortfolio";
import { createFakeSupabase } from "./fakeSupabase";

const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

function clearedMatter(i: number) {
  return {
    id: id(i), deal_id: `MS-2026-${String(i).padStart(4, "0")}`, wise_reference: `MS-2026-${String(i).padStart(4, "0")}`,
    currency: "USD", final_total: "100.00", invoice_retainer: "50.00", invoice_balance: "50.00",
    quote_approved_at: "2026-11-29T10:00:00+00:00", amount_due: 50, amount_paid: 50, payment_confirmed: true,
    payment_status: "paid", payment_settlement_status: "cleared", balance_payment_status: "paid",
    balance_paid_at: "2026-11-29T12:00:00Z", balance_amount_received: "50.00", updated_at: "2026-11-29T12:00:00Z",
  };
}

/** The invalidation authority: ledger event + Matter row update in one transaction. */
function commitReversal(tables: Record<string, Record<string, unknown>[]>, matterIndex: number) {
  const row = tables.deals.find(r => r.id === id(matterIndex))!;
  Object.assign(row, { balance_payment_status: "reversed", balance_amount_received: "0", updated_at: "2026-11-30T09:00:00Z" });
  tables.matter_evidence_ledger.push({
    id: `ffffffff-0000-4000-8000-${String(matterIndex).padStart(12, "0")}`, matter_id: id(matterIndex),
    event_type: "WISE_FINAL_BALANCE_POST_RELEASE_EXCEPTION", new_value: null,
    metadata: { kind: "reversal", currency: "USD", amount: "50.00" },
  });
}

test("pages across many Matters without dropping or duplicating any", async () => {
  const deals = Array.from({ length: 250 }, (_, i) => clearedMatter(i));
  const { client, queries } = createFakeSupabase({ deals, wise_provider_settlement_evidence: [], matter_evidence_ledger: [] });
  const outcome = await readFinancialPortfolio(client);
  assert.ok(outcome.ok);
  const [usd] = outcome.snapshot.currencies;
  assert.equal(usd.cleared, 250);
  assert.equal(usd.approvedCents, 250 * 10000);
  assert.ok(queries.every(q => q.inSize === null || q.inSize <= 100));
});

test("a reversal committed between the Matter read and the ledger read is never reported as cleared-and-refunded", async () => {
  const tables = {
    deals: [clearedMatter(1)] as Record<string, unknown>[],
    wise_provider_settlement_evidence: [] as Record<string, unknown>[],
    matter_evidence_ledger: [] as Record<string, unknown>[],
  };
  let committed = false;
  const { client } = createFakeSupabase(tables, {
    beforeRead: (table, _i, t) => {
      if (!committed && table === "matter_evidence_ledger") { commitReversal(t as typeof tables, 1); committed = true; }
    },
  });
  const outcome = await readFinancialPortfolio(client);
  assert.ok(outcome.ok);
  assert.equal(outcome.retriedPages, 1, "the moved page was re-read");
  const [usd] = outcome.snapshot.currencies;
  assert.equal(usd.reversalCents, 5000);
  assert.equal(usd.cleared, 0, "reversed Matter is not financially cleared");
  assert.equal(usd.uncleared, 1);
  assert.equal(usd.replacementReviews, 1);
  assert.equal(usd.validCents, 5000);
});

test("a page that keeps changing fails closed instead of reporting a mixed state", async () => {
  const tables = {
    deals: [clearedMatter(1)] as Record<string, unknown>[],
    wise_provider_settlement_evidence: [] as Record<string, unknown>[],
    matter_evidence_ledger: [] as Record<string, unknown>[],
  };
  let tick = 0;
  const { client } = createFakeSupabase(tables, {
    beforeRead: (table, _i, t) => {
      if (table === "matter_evidence_ledger") (t.deals[0] as Record<string, unknown>).updated_at = `2026-11-30T10:00:${String(tick++).padStart(2, "0")}Z`;
    },
  });
  assert.deepEqual(await readFinancialPortfolio(client), { ok: false, reason: "concurrent_mutation" });
});

test("any read failure fails the snapshot closed", async () => {
  for (const table of ["deals", "wise_provider_settlement_evidence", "matter_evidence_ledger"]) {
    const { client } = createFakeSupabase(
      { deals: [clearedMatter(1)], wise_provider_settlement_evidence: [], matter_evidence_ledger: [] },
      { failTables: new Set([table]) },
    );
    assert.deepEqual(await readFinancialPortfolio(client), { ok: false, reason: "read_failed" }, table);
  }
});

test("evidence beyond one page is fully read and correlated to its Matter", async () => {
  const deals = [clearedMatter(1), clearedMatter(2)];
  const ledger = Array.from({ length: 130 }, (_, i) => ({
    id: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, "0")}`, matter_id: id(2), event_type: "unrelated_event",
    metadata: null, new_value: null,
  }));
  ledger.push({ id: "ffffffff-ffff-4fff-8fff-ffffffffffff", matter_id: id(1), event_type: "canonical_quote_accepted", metadata: null,
    new_value: { matter_id: id(1), currency: "USD", quote_version: "2026-11-29T10:00:00.000Z",
      total_cents: 10000, retainer_cents: 5000, final_balance_cents: 5000 } } as never);
  const { client } = createFakeSupabase({ deals, wise_provider_settlement_evidence: [], matter_evidence_ledger: ledger });
  const outcome = await readFinancialPortfolio(client);
  assert.ok(outcome.ok);
  assert.equal(outcome.snapshot.currencies[0].acceptedCents, 10000, "acceptance on the 131st ledger row is found");
});
