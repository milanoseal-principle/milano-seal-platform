import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

async function fixture({ supervisorDisabled = false } = {}) {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  const matter = randomUUID(), va = randomUUID(), va2 = randomUUID(), supervisor = randomUUID(), task = randomUUID();
  await db.query("insert into deals(id, deal_id, status, email) values ($1, 'MS-VA-NOTIFY', 'intake_received', 'client@example.invalid')", [matter]);
  for (const [id, email, meta] of [
    [va, "va@example.invalid", { role: "virtual_assistant" }],
    [va2, "va2@example.invalid", { role: "virtual_assistant" }],
    [supervisor, "lead@example.invalid", { role: "va_manager", ...(supervisorDisabled ? { disabled: true } : {}) }],
  ] as const) {
    await db.query("insert into auth.users(id, email, raw_app_meta_data) values ($1, $2, $3)", [id, email, meta]);
  }
  await db.query("insert into va_tasks(id, matter_id, assigned_to, assigned_by, task_type) values ($1, $2, $3, $4, 'verify_upload')", [task, matter, va, supervisor]);
  // The assignment route appends this event after inserting the task.
  await db.query("insert into va_task_events(task_id, matter_id, actor_id, event_type, description) values ($1, $2, $3, 'VA_TASK_ASSIGNED', 'assigned')", [task, matter, supervisor]);
  const rows = async () => (await db.query(
    "select recipient_email, type, template_id, status, delivery_status, idempotency_key, metadata->>'event' event, subject, message from notifications where template_id = 'va_task_lifecycle_v1' order by created_at, type",
  )).rows;
  return { db, matter, va, va2, supervisor, task, rows };
}

test("each VA transition queues one internal notification to the right recipient", async () => {
  const f = await fixture();
  try {
    await f.db.query("select public.va_task_work($1, $2, 'accept')", [f.task, f.va]);
    await f.db.query("select public.va_task_work($1, $2, 'progress', 'page 1 checked')", [f.task, f.va]);
    await f.db.query("select public.va_task_work($1, $2, 'submit_review', 'ready')", [f.task, f.va]);
    await f.db.query("select public.va_task_supervise($1, $2, 'request_correction', 'fix page 2')", [f.task, f.supervisor]);
    await f.db.query("select public.va_task_work($1, $2, 'submit_review', 'fixed')", [f.task, f.va]);
    await f.db.query("select public.va_task_supervise($1, $2, 'approve')", [f.task, f.supervisor]);
    const rows = await f.rows();
    const byEvent = rows.map(r => `${r.event}->${r.recipient_email}`);
    assert.deepEqual(byEvent, [
      "VA_TASK_ASSIGNED->va@example.invalid",
      "VA_TASK_ACCEPTED->lead@example.invalid",
      "VA_TASK_PROGRESS->lead@example.invalid",
      "VA_TASK_SUBMITTED_FOR_REVIEW->lead@example.invalid",
      "VA_TASK_CORRECTION_REQUESTED->va@example.invalid",
      "VA_TASK_SUBMITTED_FOR_REVIEW->lead@example.invalid",
      "VA_TASK_REVIEW_APPROVED->va@example.invalid",
    ]);
    for (const row of rows) {
      assert.equal(row.status, "pending", "queued, not sent");
      assert.equal(row.delivery_status, "pending", "never delivered without provider evidence");
      assert.match(String(row.idempotency_key), new RegExp(`^${f.matter}:${row.type}:${row.recipient_email}$`));
      assert.doesNotMatch(`${row.subject} ${row.message}`, /client@example\.invalid|fix page 2|page 1 checked/, "internal copy carries no client details or notes");
    }
    assert.equal(new Set(rows.map(r => r.idempotency_key)).size, rows.length, "no duplicates");
    assert.ok(!rows.some(r => r.recipient_email === "client@example.invalid"), "clients never receive VA task notifications");
  } finally {
    await f.db.close();
  }
});

test("reassignment notifies the new assignee; actors and disabled recipients are skipped", async () => {
  const f = await fixture({ supervisorDisabled: true });
  try {
    await f.db.query("select public.va_task_work($1, $2, 'accept')", [f.task, f.va]);
    await f.db.query("select public.va_task_supervise($1, $2, 'reassign', 'rebalance', $3)", [f.task, f.supervisor, f.va2]);
    const rows = await f.rows();
    assert.deepEqual(rows.map(r => `${r.event}->${r.recipient_email}`), [
      "VA_TASK_ASSIGNED->va@example.invalid",
      "VA_TASK_REASSIGNED->va2@example.invalid",
    ], "disabled supervisor receives nothing; no self-notification");
  } finally {
    await f.db.close();
  }
});

test("a rolled-back transition leaves no notification behind", async () => {
  const f = await fixture();
  try {
    const before = (await f.rows()).length;
    await assert.rejects(f.db.query("select public.va_task_work($1, $2, 'progress', 'not accepted yet')", [f.task, f.va]));
    assert.equal((await f.rows()).length, before);
  } finally {
    await f.db.close();
  }
});
