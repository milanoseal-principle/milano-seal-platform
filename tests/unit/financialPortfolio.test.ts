import assert from "node:assert/strict";
import test from "node:test";
import { summarizeFinancialPortfolio, type FinanceEvidence } from "@/lib/financial/portfolio";
import { projectMatterFinance } from "@/lib/financial/projection";

const row = {
  id: "matter", deal_id: "MS-FIXTURE", currency: "USD", final_total: "13.75",
  invoice_retainer: "6.88", invoice_balance: "6.87", quote_approved_at: "2026-11-29T10:00:00+00:00",
  amount_due: 6.88, amount_paid: 6.88, payment_confirmed: true, payment_status: "paid",
  payment_settlement_status: "cleared", balance_payment_status: "reversed", balance_paid_at: "2026-11-29T12:00:00Z",
};
const approval: FinanceEvidence = {
  matter_id: "matter", event_type: "canonical_quote_accepted", metadata: null,
  new_value: { matter_id: "matter", currency: "USD", quote_version: "2026-11-29T10:00:00.000Z",
    total_cents: 1375, retainer_cents: 688, final_balance_cents: 687 },
};
const reversal: FinanceEvidence = {
  matter_id: "matter", event_type: "WISE_FINAL_BALANCE_POST_RELEASE_EXCEPTION", new_value: null,
  metadata: { currency: "USD", amount: "6.87", kind: "reversal" },
};

test("separates approvals, current receivables, money movements and currencies", () => {
  const quotation = { ...row, id: "other", deal_id: "EU-FIXTURE", currency: "EUR", payment_confirmed: false,
    payment_status: "unpaid", balance_payment_status: null, balance_paid_at: null };
  const usdFinance = projectMatterFinance(row, [{
    payment_reference: "MS-FIXTURE-F", gross_amount: 6.87, fee_amount: 0.03, net_amount: 6.84,
    currency: "USD", confirmation_result: { obligation: "final_balance" },
  }]);
  const snapshot = summarizeFinancialPortfolio([
    { row, finance: usdFinance, evidence: [approval, approval, reversal] },
    { row: quotation, finance: projectMatterFinance(quotation, []), evidence: [] },
  ]);
  const [eur, usd] = snapshot.currencies;
  assert.deepEqual([eur.currency, eur.approvedCents, eur.acceptedCents, eur.outstandingCents], ["EUR", 1375, 0, 0]);
  assert.deepEqual([usd.currency, usd.acceptedCents, usd.historicalCents, usd.validCents, usd.outstandingCents],
    ["USD", 1375, 1375, 688, 687]);
  assert.equal(usd.reversalCents, 687);
  assert.equal(usd.feeCents, null);
  assert.equal(usd.payoutCents, null);
  assert.equal(usd.postReleaseExceptions, 1);
  assert.equal(usd.replacementReviews, 1);
});
