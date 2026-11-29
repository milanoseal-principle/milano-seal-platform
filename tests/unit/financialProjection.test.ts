import assert from "node:assert/strict";
import test from "node:test";
import { projectMatterFinance } from "@/lib/financial/projection";

const matter = {
  id: "synthetic-matter", deal_id: "MS-SYNTHETIC", currency: "USD",
  final_total: "13.75", invoice_retainer: "6.88", invoice_balance: "6.87",
  quote_approved_at: "2026-11-29T12:00:00Z",
  wise_reference: "MS-SYNTHETIC-R", amount_due: "6.88", amount_paid: "6.88",
  payment_confirmed: true, payment_status: "paid", payment_settlement_status: "cleared",
};
const retainer = {
  payment_reference: "MS-SYNTHETIC-R", gross_amount: "6.88", net_amount: "6.88",
  fee_amount: "0", currency: "USD", confirmation_result: {},
};
const balance = {
  payment_reference: "MS-SYNTHETIC-F", gross_amount: "6.87", net_amount: "6.84",
  fee_amount: "0.03", currency: "USD", confirmation_result: { obligation: "final_balance" },
};
const settled = { ...matter, balance_paid_at: "2026-11-29T13:00:00Z", balance_amount_received: "6.87", balance_payment_status: "paid" };

test("separates retained credit, historical collection and Wise fees across the balance lifecycle", () => {
  const retainerOnly = projectMatterFinance(matter, [retainer]);
  assert.ok(retainerOnly);
  assert.equal(retainerOnly.projection.validCollectionCents, 688);
  assert.equal(retainerOnly.projection.outstandingCents, 687);
  assert.equal(retainerOnly.projection.financiallyCleared, false);
  const fullyPaid = projectMatterFinance(settled, [retainer, balance]);
  assert.ok(fullyPaid);
  assert.equal(fullyPaid.projection.historicalGrossCollectionCents, 1375);
  assert.equal(fullyPaid.projection.validCollectionCents, 1375);
  assert.equal(fullyPaid.projection.financiallyCleared, true);
  assert.deepEqual(fullyPaid.provider, { providerFeeCents: 3, providerNetPayoutCents: 1372 });
  assert.equal("providerFeeCents" in fullyPaid.projection, false);

  const partial = projectMatterFinance({ ...settled, balance_payment_status: "partially_refunded", balance_amount_received: "3.11" }, [retainer, balance]);
  assert.ok(partial);
  assert.equal(partial.projection.verifiedFinalBalanceCents, 311);
  assert.equal(partial.projection.validCollectionCents, 999);
  assert.equal(partial.projection.invalidatedCollectionCents, 376);
  assert.equal(partial.projection.outstandingCents, 376);

  const reversal = projectMatterFinance({ ...settled, balance_payment_status: "reversed", balance_amount_received: "0" }, [retainer, balance]);
  assert.ok(reversal);
  assert.equal(reversal.projection.historicalGrossCollectionCents, 1375);
  assert.equal(reversal.projection.invalidatedCollectionCents, 687);
  assert.equal(reversal.projection.validCollectionCents, 688);
  assert.equal(reversal.projection.outstandingCents, 687);
  assert.equal(reversal.projection.retainerSatisfied, true);
  assert.equal(reversal.projection.financiallyCleared, false);
  assert.equal(reversal.projection.replacementReviewRequired, true);
});

test("leaves missing history unknown and only publishes a current, safe payment instruction", () => {
  assert.equal(projectMatterFinance({ ...matter, final_total: "13.751" }, []), null);
  const pending = { ...matter, balance_payment_status: "pending", balance_payment_link: "https://wise.com/pay/fixture" };
  assert.equal(projectMatterFinance(pending, [])?.projection.instruction?.obligation, "final_balance");
  assert.equal(projectMatterFinance({ ...pending, balance_payment_link: "https://wise.com@elsewhere.test/" }, [])?.projection.instruction, null);
  assert.equal(projectMatterFinance({ ...pending, balance_payment_status: "reversed" }, [])?.projection.instruction, null);
  const historyMissing = projectMatterFinance({ ...settled, balance_payment_status: "reversed" }, [retainer]);
  assert.equal(historyMissing?.projection.historicalGrossCollectionCents, null);
  assert.equal(historyMissing?.projection.invalidatedCollectionCents, null);
  assert.equal(historyMissing?.provider.providerFeeCents, null);
});
