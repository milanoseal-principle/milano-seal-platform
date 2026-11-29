// Run with Node's react-server condition and scripts/certification/server-condition.mjs.
import assert from "node:assert/strict";
import { reconcilePendingWiseFinalBalances } from "../../lib/wise/reconciliation.ts";

const issued = new Date(Date.now() - 86_400_000).toISOString();
const settled = new Date(Date.now() - 3_600_000).toISOString();
const resourceId = "9858e4b0-7dd5-4ed8-8bc5-7a3e850c2597";
const pending = Array.from({ length: 103 }, (_, index) => ({
  id: String(index + 1).padStart(3, "0"),
  matter_id: String(index + 1),
  wise_reference: `MS-TEST-${index + 1}-F`,
  payment_amount: "6.87",
  payment_currency: index === 101 ? "EUR" : "USD",
  created_at: issued,
}));
let statementRequests = 0;
const confirmations = [];
const cursors = [];
const admin = {
  from(table) {
    assert.equal(table, "payments");
    let cursor = "";
    return {
      select() { return this; },
      eq(column, value) {
        assert.equal(value, { payment_type: "final_balance", payment_status: "awaiting_payment" }[column]);
        return this;
      },
      gte(column, value) { assert.equal(column, "created_at"); assert.ok(value < issued); return this; },
      lt(column, value) { assert.equal(column, "created_at"); assert.ok(value > settled); return this; },
      order(column) { assert.equal(column, "id"); return this; },
      limit(value) { assert.equal(value, 100); return this; },
      gt(column, value) { assert.equal(column, "id"); cursor = value; return this; },
      then(resolve) {
        cursors.push(cursor);
        resolve({ data: pending.filter(row => row.id > cursor).slice(0, 100) });
      },
    };
  },
  async rpc(name, args) {
    assert.equal(name, "confirm_wise_final_balance_from_provider_notification");
    confirmations.push(args);
    return { error: null };
  },
};

const credit = reference => ({
  type: "CREDIT",
  date: settled,
  amount: { value: 6.84, currency: "USD" },
  totalFees: { value: -0.03, currency: "USD" },
  details: { paymentReference: reference },
  referenceNumber: resourceId,
});
const report = await reconcilePendingWiseFinalBalances({
  admin,
  getStandardBalance: async currency => ({ id: currency }),
  getBalanceStatement: async ({ currency }) => {
    statementRequests++;
    if (currency === "EUR") throw Error("Synthetic statement access failure");
    return {
      transactions: [
        credit("MS-TEST-1-F-EXTRA"),
        credit("MS-TEST-3"),
        credit("MS-TEST-5-F"),
        credit("MS-TEST-5-F"),
        credit("MS-TEST-103-F"),
      ],
    };
  },
});

assert.deepEqual(cursors, ["", "100"]);
assert.equal(statementRequests, 2);
assert.deepEqual(report, { checked: 103, confirmed: 1, failed: 1 });
assert.equal(confirmations.length, 1);
const confirmation = confirmations[0];
assert.equal(confirmation.p_payment_reference, "MS-TEST-103-F");
assert.equal(confirmation.p_provider_resource_id, resourceId);
assert.deepEqual(
  [confirmation.p_gross_amount, confirmation.p_net_amount, confirmation.p_fee_amount],
  [6.87, 6.84, 0.03],
);
console.log("Wise final-balance recovery fixture passed");
