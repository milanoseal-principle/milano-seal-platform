import assert from "node:assert/strict";
import test from "node:test";
import { summarizeFinancialPortfolio, type FinanceEvidence } from "@/lib/financial/portfolio";
import { projectMatterFinance } from "@/lib/financial/projection";

const base = {
  final_total: "100.00", invoice_retainer: "50.00", invoice_balance: "50.00",
  quote_approved_at: "2026-11-29T10:00:00+00:00", amount_due: 50, amount_paid: 50,
  payment_confirmed: true, payment_status: "paid", payment_settlement_status: "cleared",
  balance_payment_status: "pending", balance_paid_at: null, balance_amount_received: null,
};

function row(id: string, currency: string, over: Record<string, unknown> = {}) {
  return { ...base, id, deal_id: `MS-${id}`, wise_reference: `MS-${id}`, currency, ...over };
}

function acceptance(r: ReturnType<typeof row>, over: Record<string, unknown> = {}): FinanceEvidence {
  return {
    matter_id: r.id, event_type: "canonical_quote_accepted", metadata: null,
    new_value: { matter_id: r.id, currency: r.currency, quote_version: "2026-11-29T10:00:00.000Z",
      total_cents: 10000, retainer_cents: 5000, final_balance_cents: 5000, ...over },
  };
}

function settlement(ref: string, currency: string, gross: number, fee: number, obligation?: string) {
  return { payment_reference: ref, gross_amount: gross, fee_amount: fee, net_amount: +(gross - fee).toFixed(2), currency,
    confirmation_result: obligation ? { obligation } : {} };
}

function entry(r: ReturnType<typeof row>, settlements: ReturnType<typeof settlement>[], evidence: FinanceEvidence[]) {
  return { row: r, finance: projectMatterFinance(r, settlements), evidence };
}

test("currencies are never combined", () => {
  const usd = row("A", "USD");
  const eur = row("B", "EUR");
  const snap = summarizeFinancialPortfolio([
    entry(usd, [settlement("MS-A", "USD", 50, 1.5)], [acceptance(usd)]),
    entry(eur, [settlement("MS-B", "EUR", 50, 2)], [acceptance(eur)]),
  ]);
  assert.deepEqual(snap.currencies.map(c => c.currency), ["EUR", "USD"]);
  for (const c of snap.currencies) {
    assert.equal(c.approvedCents, 10000);
    assert.equal(c.validCents, 5000);
  }
});

test("gross collections, provider fees and net payouts are reported separately, never summed", () => {
  const r = row("A", "USD");
  const [usd] = summarizeFinancialPortfolio([entry(r, [settlement("MS-A", "USD", 50, 1.5)], [acceptance(r)])]).currencies;
  assert.equal(usd.historicalCents, 5000);
  assert.equal(usd.feeCents, 150);
  assert.equal(usd.payoutCents, 4850);
  assert.equal(usd.validCents, 5000, "valid collections are gross, not gross+net");
  assert.equal(usd.outstandingCents, 5000);
});

test("approved but not accepted obligations are not counted as accepted receivables", () => {
  const r = row("A", "USD", { payment_confirmed: false, payment_status: "unpaid", amount_paid: 0,
    payment_link: "https://wise.com/pay/r/fixture" });
  const [usd] = summarizeFinancialPortfolio([entry(r, [], [])]).currencies;
  assert.equal(usd.approvedCents, 10000);
  assert.equal(usd.acceptedCents, 0);
  assert.equal(usd.outstandingCents, 0);
  assert.equal(usd.validCents, 0, "a payment instruction is not money");
  assert.equal(usd.historicalCents, 0);
  assert.equal(usd.feeCents, null, "no collections → fees unavailable, not zero");
});

test("acceptance must match the exact approved quote version, amounts, currency and Matter", () => {
  const r = row("A", "USD");
  const mismatches = [
    { quote_version: "2026-11-28T10:00:00.000Z" },
    { total_cents: 9999 },
    { retainer_cents: 4000, final_balance_cents: 6000 },
    { currency: "EUR" },
    { matter_id: "other" },
  ];
  for (const over of mismatches) {
    const [usd] = summarizeFinancialPortfolio([entry(r, [], [acceptance(r, over)])]).currencies;
    assert.equal(usd.acceptedCents, 0, JSON.stringify(over));
  }
  const dup = summarizeFinancialPortfolio([entry(r, [], [acceptance(r), acceptance(r)])]).currencies[0];
  assert.equal(dup.acceptedCents, 10000, "duplicate acceptance evidence counts once");
});

test("partial refund is verified separately and the Matter becomes uncleared with replacement review", () => {
  const r = row("A", "USD", { balance_payment_status: "partially_refunded", balance_paid_at: "2026-11-29T12:00:00Z",
    balance_amount_received: "30.00" });
  const refund: FinanceEvidence = { matter_id: "A", event_type: "WISE_FINAL_BALANCE_INVALIDATED", new_value: null,
    metadata: { kind: "refund", currency: "USD", amount: "20.00" } };
  const [usd] = summarizeFinancialPortfolio([entry(r,
    [settlement("MS-A", "USD", 50, 1), settlement("MS-A-F", "USD", 50, 1, "final_balance")],
    [acceptance(r), refund])]).currencies;
  assert.equal(usd.refundCents, 2000);
  assert.equal(usd.reversalCents, 0);
  assert.equal(usd.historicalCents, 10000);
  assert.equal(usd.validCents, 8000);
  assert.equal(usd.outstandingCents, 2000);
  assert.equal(usd.cleared, 0);
  assert.equal(usd.uncleared, 1);
  assert.equal(usd.replacementReviews, 1);
  assert.equal(usd.postReleaseExceptions, 0);
});

test("refund evidence in another currency is not attributed", () => {
  const r = row("A", "USD", { balance_payment_status: "refunded", balance_paid_at: "2026-11-29T12:00:00Z", balance_amount_received: "0" });
  const foreign: FinanceEvidence = { matter_id: "A", event_type: "WISE_FINAL_BALANCE_INVALIDATED", new_value: null,
    metadata: { kind: "refund", currency: "EUR", amount: "50.00" } };
  const [usd] = summarizeFinancialPortfolio([entry(r, [], [foreign])]).currencies;
  assert.equal(usd.refundCents, 0);
});

test("fully settled Matter is financially cleared; unknown provider fees stay unavailable", () => {
  const r = row("A", "USD", { balance_payment_status: "paid", balance_paid_at: "2026-11-29T12:00:00Z", balance_amount_received: "50.00" });
  const [usd] = summarizeFinancialPortfolio([entry(r,
    [settlement("MS-A", "USD", 50, 1)], // final-balance provider evidence absent
    [acceptance(r)])]).currencies;
  assert.equal(usd.cleared, 1);
  assert.equal(usd.validCents, 10000);
  assert.equal(usd.outstandingCents, 0);
  assert.equal(usd.feeCents, null, "incomplete provider evidence never yields a partial fee total");
  assert.equal(usd.payoutCents, null);
});

test("Matters whose financial facts are invalid are counted as unavailable, not as zero", () => {
  const broken = row("A", "USD", { invoice_balance: "49.00" }); // retainer + balance ≠ total
  const unknownCurrency = row("B", "usd");
  const snap = summarizeFinancialPortfolio([entry(broken, [], []), entry(unknownCurrency, [], [])]);
  assert.equal(snap.unavailableMatters, 2);
  assert.equal(snap.currencies.length, 0);
});
