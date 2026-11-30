import assert from "node:assert/strict";
import test from "node:test";

import { loadReplacementReviews, recordReplacementReview } from "@/lib/financial/replacementReview";
import { createFakeSupabase } from "./fakeSupabase";

const uuid = (prefix: string, i: number) => `${prefix}0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

function matter(id: string, cleared: boolean) {
  return {
    id, deal_id: `MS-2026-${id.slice(-4)}`, currency: "USD", final_total: "13.75",
    invoice_retainer: "6.88", invoice_balance: "6.87", quote_approved_at: "2026-11-29T10:00:00+00:00",
    amount_due: 6.88, amount_paid: 6.88, payment_confirmed: true, payment_status: "paid",
    payment_settlement_status: "cleared", wise_reference: `MS-2026-${id.slice(-4)}`,
    balance_paid_at: "2026-11-29T12:00:00Z",
    balance_payment_status: cleared ? "paid" : "refunded",
    balance_amount_received: cleared ? "6.87" : "0",
    is_paid_and_released: true, delivery_status: "delivered",
  };
}

function invalidation(id: string, matterId: string, occurredAt: string) {
  return {
    id, matter_id: matterId, occurred_at: occurredAt, source: "wise-final-balance-invalidation",
    source_reference: `wise-resource-${id.slice(-4)}`, provider_event_id: `wise-final-balance-invalidation:${id}`,
    evidence_reference: "synthetic://fixture", metadata: { kind: "refund", currency: "USD", amount: "6.87" },
    event_type: "WISE_FINAL_BALANCE_POST_RELEASE_EXCEPTION",
  };
}

function finding(eventId: string, actor = "reviewer-1") {
  return {
    id: `finding-${eventId}`, matter_id: "n/a", source: "wise-final-balance-review", source_reference: eventId,
    actor_id: actor, occurred_at: "2026-11-30T00:00:00Z", provider_event_id: `wise-final-balance-review:${eventId}`,
    new_value: { disposition: "reviewed", notes: "Checked provider statement." },
  };
}

test("queue reads beyond the first 100 events and never drops an older unresolved case", async () => {
  const deals: Record<string, unknown>[] = [];
  const ledger: Record<string, unknown>[] = [];
  // 140 reviewed events on financially cleared Matters, all newer than the unresolved one.
  for (let i = 0; i < 140; i++) {
    const m = uuid("a", i);
    deals.push(matter(m, true));
    const e = uuid("b", i);
    ledger.push(invalidation(e, m, `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T00:00:00Z`));
    ledger.push(finding(e));
  }
  // The oldest event, with the highest id (last in keyset order), unresolved.
  const oldMatter = uuid("c", 1);
  deals.push(matter(oldMatter, false));
  const oldEvent = uuid("f", 999);
  ledger.push(invalidation(oldEvent, oldMatter, "2026-01-01T00:00:00Z"));

  const { client, queries } = createFakeSupabase({ matter_evidence_ledger: ledger, deals, wise_provider_settlement_evidence: [] });
  const queue = await loadReplacementReviews(client);
  assert.ok(queue);
  assert.equal(queue[0].id, oldEvent, "oldest unresolved case is first");
  assert.equal(queue[0].unresolved, true);
  assert.equal(queue.filter(entry => !entry.unresolved).length, 100, "cleared+reviewed history is bounded");
  assert.ok(queries.every(q => q.inSize === null || q.inSize <= 100), "every .in() read is bounded");
  assert.ok(queries.filter(q => q.table === "matter_evidence_ledger" && q.limit === 100).length >= 2, "event reads are paginated");
});

test("recorded findings do not clear an uncleared Matter: it stays in the queue as unresolved", async () => {
  const m = uuid("a", 1);
  const e = uuid("b", 1);
  const { client } = createFakeSupabase({
    deals: [matter(m, false)],
    matter_evidence_ledger: [invalidation(e, m, "2026-11-20T00:00:00Z"), finding(e)],
    wise_provider_settlement_evidence: [],
  });
  const queue = await loadReplacementReviews(client);
  assert.equal(queue?.length, 1);
  assert.ok(queue?.[0].review, "review persisted and visible");
  assert.equal(queue?.[0].unresolved, true);
  assert.equal(queue?.[0].projection?.financiallyCleared, false);
  assert.equal(queue?.[0].projection?.replacementReviewRequired, true);
  assert.equal(queue?.[0].projection?.instruction, null, "review never creates a payment instruction");
});

test("any read failure fails the whole queue closed", async () => {
  for (const table of ["matter_evidence_ledger", "deals", "wise_provider_settlement_evidence"]) {
    const m = uuid("a", 1);
    const { client } = createFakeSupabase({
      deals: [matter(m, false)],
      matter_evidence_ledger: [invalidation(uuid("b", 1), m, "2026-11-20T00:00:00Z")],
      wise_provider_settlement_evidence: [],
    }, { failTables: new Set([table]) });
    assert.equal(await loadReplacementReviews(client), null, table);
  }
});

test("review recording: unknown event, compatible replay, conflicting replay, write failure", async () => {
  const m = uuid("a", 1);
  const e = uuid("b", 1);
  const tables = { matter_evidence_ledger: [invalidation(e, m, "2026-11-20T00:00:00Z")] as Record<string, unknown>[] };
  const { client } = createFakeSupabase(tables, { uniqueKeys: { matter_evidence_ledger: "provider_event_id" } });
  const findingBody = { disposition: "reviewed" as const, notes: "Checked." };

  assert.deepEqual(await recordReplacementReview(client, uuid("9", 9), "reviewer-1", findingBody), { status: 404 });
  assert.deepEqual(await recordReplacementReview(client, e, "reviewer-1", findingBody), { status: 201 });
  assert.deepEqual(await recordReplacementReview(client, e, "reviewer-1", findingBody), { status: 200 }, "compatible replay");
  assert.deepEqual(await recordReplacementReview(client, e, "reviewer-2", findingBody), { status: 409 }, "different actor");
  assert.deepEqual(await recordReplacementReview(client, e, "reviewer-1", { ...findingBody, notes: "Other" }), { status: 409 });
  assert.deepEqual(await recordReplacementReview(client, e, "reviewer-1", { disposition: "escalated", notes: "Checked." }), { status: 409 });
  assert.equal(tables.matter_evidence_ledger.filter(r => r.source === "wise-final-balance-review").length, 1,
    "exactly one append-only finding; invalidation evidence untouched");
  assert.ok(tables.matter_evidence_ledger.some(r => r.id === e), "invalidation event preserved");

  const failing = createFakeSupabase({ matter_evidence_ledger: [invalidation(e, m, "2026-11-20T00:00:00Z")] },
    { failTables: new Set(["matter_evidence_ledger:insert"]) });
  assert.deepEqual(await recordReplacementReview(failing.client, e, "reviewer-1", findingBody), { status: 503 });
  const unreadable = createFakeSupabase({}, { failTables: new Set(["matter_evidence_ledger"]) });
  assert.deepEqual(await recordReplacementReview(unreadable.client, e, "reviewer-1", findingBody), { status: 503 });
});
