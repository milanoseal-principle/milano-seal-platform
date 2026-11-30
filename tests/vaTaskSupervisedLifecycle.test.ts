import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };

const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

async function fixture() {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  const matter = randomUUID();
  const otherMatter = randomUUID();
  for (const id of [matter, otherMatter]) {
    await db.query("insert into deals(id, deal_id, status) values ($1, $2, 'intake_received')", [id, "MS-VA-" + id.slice(0, 6)]);
  }
  const file = randomUUID();
  const foreignFile = randomUUID();
  await db.query("insert into files(id, deal_id, filename) values ($1, $2, 'evidence.pdf'), ($3, $4, 'other.pdf')", [file, matter, foreignFile, otherMatter]);
  const va = randomUUID(), va2 = randomUUID(), supervisor = randomUUID();
  const task = randomUUID();
  await db.query(
    "insert into va_tasks(id, matter_id, assigned_to, assigned_by, task_type) values ($1, $2, $3, $4, 'verify_upload')",
    [task, matter, va, supervisor],
  );
  const work = (actor: string, action: string, note: string | null = null, evidence: string | null = null) =>
    db.query("select public.va_task_work($1, $2, $3, $4, $5)", [task, actor, action, note, evidence]);
  const supervise = (actor: string, action: string, note: string | null = null, assignee: string | null = null) =>
    db.query("select public.va_task_supervise($1, $2, $3, $4, $5)", [task, actor, action, note, assignee]);
  const state = async () => (await db.query("select status, assigned_to, completed_at from va_tasks where id = $1", [task])).rows[0];
  const events = async () => (await db.query("select event_type, actor_id, evidence_file_id from va_task_events where task_id = $1 order by created_at, event_type", [task])).rows;
  return { db, va, va2, supervisor, task, file, foreignFile, work, supervise, state, events };
}

const rejects = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: Error) => error.message.includes(code));

test("VA work lifecycle: accept, progress, evidence on the same Matter, submit for review", async () => {
  const f = await fixture();
  try {
    await rejects(f.work(f.va2, "accept"), "VA_TASK_NOT_ASSIGNED");
    await rejects(f.work(f.va, "progress", "too early"), "VA_TASK_STATE_CONFLICT");
    await f.work(f.va, "accept");
    assert.equal((await f.state()).status, "in_progress");
    await rejects(f.work(f.va, "accept"), "VA_TASK_STATE_CONFLICT");
    await rejects(f.work(f.va, "progress", "   "), "VA_TASK_NOTE_REQUIRED");
    await rejects(f.work(f.va, "progress", "x".repeat(1001)), "VA_TASK_NOTE_TOO_LONG");
    await rejects(f.work(f.va, "progress", "evidence from another Matter", f.foreignFile), "VA_TASK_EVIDENCE_INVALID");
    await rejects(f.work(f.va, "progress", "missing file", randomUUID()), "VA_TASK_EVIDENCE_INVALID");
    await f.work(f.va, "progress", "Checked ID scan", f.file);
    await rejects(f.work(f.va, "submit_review"), "VA_TASK_NOTE_REQUIRED");
    await f.work(f.va, "submit_review", "Ready for review", f.file);
    assert.equal((await f.state()).status, "review");
    const events = await f.events();
    assert.deepEqual(events.map(e => e.event_type).filter(t => t !== "VA_TASK_CREATED"),
      ["VA_TASK_ACCEPTED", "VA_TASK_PROGRESS", "VA_TASK_SUBMITTED_FOR_REVIEW"]);
    assert.ok(events.every(e => e.actor_id === f.va));
    assert.equal(events.filter(e => e.evidence_file_id === f.file).length, 2);
  } finally {
    await f.db.close();
  }
});

test("supervisor review: self-review denied, correction loop, approval completes", async () => {
  const f = await fixture();
  try {
    await f.work(f.va, "accept");
    await f.work(f.va, "submit_review", "First pass");
    await rejects(f.supervise(f.va, "approve"), "VA_TASK_SELF_REVIEW");
    await rejects(f.supervise(f.supervisor, "request_correction"), "VA_TASK_NOTE_REQUIRED");
    await f.supervise(f.supervisor, "request_correction", "Scan is cropped; re-upload");
    assert.equal((await f.state()).status, "in_progress");
    await rejects(f.supervise(f.supervisor, "approve"), "VA_TASK_STATE_CONFLICT");
    await f.work(f.va, "submit_review", "Corrected");
    await f.supervise(f.supervisor, "approve", "Looks right");
    const done = await f.state();
    assert.equal(done.status, "completed");
    assert.ok(done.completed_at);
    await rejects(f.supervise(f.supervisor, "approve"), "VA_TASK_STATE_CONFLICT");
    await rejects(f.work(f.va, "progress", "after completion"), "VA_TASK_STATE_CONFLICT");
    const types = (await f.events()).map(e => e.event_type);
    for (const t of ["VA_TASK_CORRECTION_REQUESTED", "VA_TASK_REVIEW_APPROVED"]) assert.ok(types.includes(t), t);
  } finally {
    await f.db.close();
  }
});

test("reassignment moves ownership and the previous assignee loses access", async () => {
  const f = await fixture();
  try {
    await f.work(f.va, "accept");
    await rejects(f.supervise(f.supervisor, "reassign", "rebalancing", f.va), "VA_TASK_ASSIGNEE_INVALID");
    await rejects(f.supervise(f.supervisor, "reassign", null, f.va2), "VA_TASK_NOTE_REQUIRED");
    await f.supervise(f.supervisor, "reassign", "Workload rebalancing", f.va2);
    const moved = await f.state();
    assert.equal(moved.assigned_to, f.va2);
    assert.equal(moved.status, "pending");
    await rejects(f.work(f.va, "accept"), "VA_TASK_NOT_ASSIGNED");
    await f.work(f.va2, "accept");
    await rejects(f.supervise(f.va2, "reassign", "self", f.va), "VA_TASK_SELF_REVIEW");
  } finally {
    await f.db.close();
  }
});

test("new transition functions are service-role only", async () => {
  const f = await fixture();
  try {
    const grants = (await f.db.query(`
      select p.proname, r.rolname, has_function_privilege(r.rolname, p.oid, 'execute') allowed
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) r
      where n.nspname = 'public' and p.proname in ('va_task_work', 'va_task_supervise')`)).rows;
    assert.equal(grants.length, 6);
    for (const row of grants) assert.equal(row.allowed, row.rolname === "service_role", `${row.proname} ${row.rolname}`);
  } finally {
    await f.db.close();
  }
});
