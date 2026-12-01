import { test } from "node:test";
import assert from "node:assert/strict";
import { computePartnerPerformance } from "../../lib/alliance/performance";

test("no data yields UNKNOWN rates, never invented figures", () => {
  const p = computePartnerPerformance([], []);
  assert.equal(p.assignments_total.value, 0);
  assert.deepEqual([p.completion_rate.status, p.completion_rate.value], ["UNKNOWN", null]);
  assert.deepEqual([p.median_completion_hours.status, p.median_completion_hours.value], ["UNKNOWN", null]);
});

test("figures come from persisted assignments and events only", () => {
  const t = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
  const p = computePartnerPerformance(
    [
      { id: "a", assignment_status: "completed", created_at: t(0), updated_at: t(10) },
      { id: "b", assignment_status: "completed", created_at: t(0), updated_at: t(20) },
      { id: "c", assignment_status: "declined", created_at: t(0), updated_at: t(1) },
      { id: "d", assignment_status: "in_progress", created_at: t(0), updated_at: t(2) },
    ],
    [
      { assignment_id: "a", event_type: "CORRECTION_REQUESTED", actor_type: "operator" },
      { assignment_id: "a", event_type: "CORRECTION_RESPONSE", actor_type: "partner" },
      { assignment_id: "b", event_type: "ESCALATION", actor_type: "partner" },
      { assignment_id: "b", event_type: "EVIDENCE", actor_type: "partner" },
    ],
  );
  assert.deepEqual([p.assignments_total.value, p.active.value, p.completed.value, p.declined.value], [4, 1, 2, 1]);
  assert.equal(p.completion_rate.value, 0.667);
  assert.equal(p.median_completion_hours.value, 15);
  assert.deepEqual([p.corrections_requested.value, p.corrections_answered.value, p.escalations.value, p.evidence_submissions.value], [1, 1, 1, 1]);
});
