import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

async function fixture() {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  const matter = randomUUID(), other = randomUUID(), profile = randomUUID(), partnerUser = randomUUID(), opUser = randomUUID();
  for (const id of [matter, other]) await db.query("insert into deals(id, deal_id, status) values ($1, $2, 'intake_received')", [id, "MS-AL-" + id.slice(0, 5)]);
  const file = randomUUID(), foreign = randomUUID();
  await db.query("insert into files(id, deal_id, filename) values ($1, $2, 'scan.pdf'), ($3, $4, 'x.pdf')", [file, matter, foreign, other]);
  await db.query("insert into auth.users(id, email, raw_app_meta_data) values ($1, 'partner@example.invalid', '{\"role\":\"alliance_partner\"}'), ($2, 'dispatcher@example.invalid', '{\"role\":\"admin_operator\"}')", [partnerUser, opUser]);
  await db.query("insert into operator_profiles(id, full_name, email, state, onboarding_status) values ($1, 'P', 'p@example.invalid', 'FL', 'approved')", [profile]);
  await db.query("insert into operators(user_id, email, role, is_active, profile_id) values ($1, 'acct@example.invalid', 'alliance_partner', true, $2)", [partnerUser, profile]);
  const assignment = randomUUID();
  await db.query("insert into operator_assignments(id, operator_id, deal_id, assigned_by, assignment_status) values ($1, $2, $3, 'dispatcher@example.invalid', 'offered')", [assignment, profile, matter]);
  const report = (kind: string, note: string | null, evidence: string | null = null, who = profile) =>
    db.query("select public.partner_assignment_report($1, $2, $3, $4, $5)", [assignment, who, kind, note, evidence]);
  const review = (action: string, note: string | null) => db.query("select public.operator_assignment_review($1, 'dispatcher@example.invalid', $2, $3)", [assignment, action, note]);
  const setStatus = (status: string) => db.query("update operator_assignments set assignment_status = $1 where id = $2", [status, assignment]);
  const notes = async () => (await db.query("select recipient_email, metadata->>'event' event, status, delivery_status from notifications where template_id = 'alliance_assignment_v1' order by created_at")).rows;
  return { db, profile, assignment, file, foreign, report, review, setStatus, notes };
}
const rejects = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: Error) => e.message.includes(code));

test("partner reporting, evidence scope, correction loop and completion guard", async () => {
  const f = await fixture();
  try {
    await rejects(f.report("progress", "too early"), "INVALID_ASSIGNMENT_TRANSITION");
    await f.setStatus("accepted");
    await rejects(f.report("progress", "x", null, randomUUID()), "ASSIGNMENT_NOT_FOUND");
    await rejects(f.report("progress", " "), "ASSIGNMENT_NOTE_REQUIRED");
    await f.report("progress", "Signer confirmed for Tuesday");
    await rejects(f.report("evidence", "no file"), "ASSIGNMENT_EVIDENCE_INVALID");
    await rejects(f.report("evidence", "wrong matter", f.foreign), "ASSIGNMENT_EVIDENCE_INVALID");
    await f.report("evidence", "Executed journal page", f.file);
    await rejects(f.report("correction_response", "nothing open"), "NO_OPEN_CORRECTION");
    await f.setStatus("in_progress");
    await f.review("request_correction", "Seal impression illegible");
    await rejects(f.review("request_correction", "again"), "CORRECTION_ALREADY_OPEN");
    await rejects(f.setStatus("completed"), "CORRECTION_OPEN");
    await f.report("correction_response", "Re-sealed and rescanned", f.file);
    await f.review("acknowledge", "Evidence accepted");
    await f.setStatus("completed");
    const types = (await f.db.query("select event_type, actor_type from operator_assignment_events where assignment_id = $1 order by created_at", [f.assignment])).rows;
    assert.deepEqual(types.map(t => `${t.actor_type}:${t.event_type}`), [
      "partner:PROGRESS", "partner:EVIDENCE", "operator:CORRECTION_REQUESTED", "partner:CORRECTION_RESPONSE", "operator:REVIEWED",
    ]);
    const routed = (await f.notes()).map(n => `${n.event}->${n.recipient_email}`);
    assert.deepEqual(routed, [
      "PROGRESS->dispatcher@example.invalid", "EVIDENCE->dispatcher@example.invalid",
      "CORRECTION_REQUESTED->partner@example.invalid", "CORRECTION_RESPONSE->dispatcher@example.invalid",
      "REVIEWED->partner@example.invalid",
    ]);
    assert.ok((await f.notes()).every(n => n.status === "pending" && n.delivery_status === "pending"));
  } finally {
    await f.db.close();
  }
});

test("a suspended partner cannot accept, work, report or complete", async () => {
  const f = await fixture();
  try {
    await f.db.query("update operator_profiles set onboarding_status = 'suspended' where id = $1", [f.profile]);
    await rejects(f.setStatus("accepted"), "PARTNER_NOT_IN_GOOD_STANDING");
    await f.db.query("update operator_profiles set onboarding_status = 'approved' where id = $1", [f.profile]);
    await f.setStatus("accepted");
    await f.db.query("update operator_profiles set onboarding_status = 'suspended' where id = $1", [f.profile]);
    await rejects(f.report("progress", "still working"), "PARTNER_NOT_IN_GOOD_STANDING");
    await rejects(f.setStatus("in_progress"), "PARTNER_NOT_IN_GOOD_STANDING");
    // Declining or reassignment away from a suspended partner stays possible.
    await f.setStatus("reassigned");
  } finally {
    await f.db.close();
  }
});
