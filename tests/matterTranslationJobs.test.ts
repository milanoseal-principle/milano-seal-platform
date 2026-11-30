import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function fixture(db: Db) {
  const matter = randomUUID(), other = randomUUID(), source = randomUUID();
  for (const id of [matter, other]) {
    await db.query("insert into deals(id,deal_id,email,status) values($1,$2,'translation@example.invalid','intake_received')", [id, "SIM-" + id]);
  }
  await db.query("insert into document_versions(id,matter_id,stage,file_hash,actor,source_file,storage_path) values($1,$2,'executed',$3,'fixture',$4,$4)",
    [source, matter, digest("source:" + source), `fixture/${source}.pdf`]);
  const version = async (matterId: string, parent: string | null, stage = "translation") => {
    const id = randomUUID();
    await db.query("insert into document_versions(id,matter_id,stage,parent_version_id,file_hash,actor,source_file,storage_path) values($1,$2,$3,$4,$5,'fixture',$6,$6)",
      [id, matterId, stage, parent, digest("v:" + id), `fixture/${id}.pdf`]);
    return id;
  };
  return { matter, other, source, version };
}

const open = (db: Db, actor: string, matter: string, source: string, basis = "CLIENT_REQUEST", rule: string | null = null) =>
  db.query("select public.open_matter_translation($1,$2,$3,'en','it','certified',$4,$5) r", [actor, matter, source, basis, rule]).then(r => r.rows[0].r as Record<string, unknown>);
const move = (db: Db, job: string, actor: string, action: string, expected: string, extra: { ref?: string; version?: string; reason?: string } = {}) =>
  db.query("select public.transition_matter_translation($1,$2,$3,$4,$5,$6,$7) r", [job, actor, action, expected, extra.ref ?? null, extra.version ?? null, extra.reason ?? null])
    .then(r => r.rows[0].r as Record<string, unknown>);

test("translation lifecycle binds exact lineage and requires independent QC", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const { matter, other, source, version } = await fixture(db);
    const operator = randomUUID(), translatorDesk = randomUUID(), reviewer = randomUUID();
    const opened = await open(db, operator, matter, source);
    assert.equal(opened.status, "REQUESTED");
    assert.equal((await open(db, operator, matter, source)).duplicate, true, "one active job per source and language");
    await assert.rejects(open(db, operator, other, source), /TRANSLATION_SOURCE_NOT_IN_MATTER/);
    await assert.rejects(open(db, operator, matter, source, "RECEIVING_AUTHORITY_REQUIREMENT"), /TRANSLATION_REQUIREMENT_RULE_REQUIRED/);
    const job = String(opened.job_id);
    const readiness = async () => (await db.query("select public.matter_translation_readiness($1) r", [matter])).rows[0].r as Record<string, unknown>;
    assert.equal((await readiness()).ready, false);

    await assert.rejects(move(db, job, operator, "submit", "REQUESTED"), /INVALID_TRANSLATION_TRANSITION/);
    await assert.rejects(move(db, job, operator, "assign", "REQUESTED", { ref: "bad ref with spaces" }), /TRANSLATOR_REFERENCE_REQUIRED/);
    await move(db, job, operator, "assign", "REQUESTED", { ref: "vendor:synthetic-translator" });
    await assert.rejects(move(db, job, operator, "assign", "REQUESTED", { ref: "vendor:x" }), /STALE_TRANSLATION_JOB/);

    const orphan = await version(matter, null, "translation");
    await assert.rejects(move(db, job, translatorDesk, "submit", "ASSIGNED", { version: orphan }), /TRANSLATION_LINEAGE_REQUIRED/);
    const foreignParent = await version(other, null, "executed");
    const foreign = await version(other, foreignParent);
    await assert.rejects(move(db, job, translatorDesk, "submit", "ASSIGNED", { version: foreign }), /TRANSLATION_VERSION_NOT_IN_MATTER/);
    const translated = await version(matter, source);
    await move(db, job, translatorDesk, "submit", "ASSIGNED", { version: translated });

    await assert.rejects(move(db, job, translatorDesk, "qc_pass", "SUBMITTED", { reason: "self review" }), /TRANSLATION_QC_SEPARATION_REQUIRED/);
    await assert.rejects(move(db, job, reviewer, "qc_pass", "SUBMITTED"), /TRANSLATION_QC_REASON_REQUIRED/);
    await move(db, job, reviewer, "qc_fail", "SUBMITTED", { reason: "Terminology mismatch on page 2" });
    await move(db, job, operator, "assign", "QC_FAILED", { ref: "vendor:synthetic-translator" });
    const corrected = await version(matter, source);
    await move(db, job, translatorDesk, "submit", "ASSIGNED", { version: corrected });
    const passed = await move(db, job, reviewer, "qc_pass", "SUBMITTED", { reason: "Independent QC against the exact source" });
    assert.equal(passed.status, "QC_PASSED");
    assert.equal((await move(db, job, reviewer, "qc_pass", "QC_PASSED", { reason: "replay" })).duplicate, true, "replay is idempotent");
    await assert.rejects(move(db, job, operator, "cancel", "QC_PASSED", { reason: "late" }), /INVALID_TRANSLATION_TRANSITION/);

    const ready = await readiness();
    assert.deepEqual([ready.ready, ready.qc_passed, ready.release_gate], [true, 1, "NOT_ENFORCED_PENDING_APPROVAL"]);
    const events = (await db.query("select action, to_status from matter_translation_events where job_id=$1 order by created_at, id", [job])).rows;
    assert.equal(events.length, 7);
    await assert.rejects(db.query("update matter_translation_events set reason='x' where job_id=$1", [job]), /TRANSLATION_EVENTS_APPEND_ONLY/);
    await assert.rejects(db.query("delete from matter_translation_events where job_id=$1", [job]), /TRANSLATION_EVENTS_APPEND_ONLY/);
  } finally {
    await db.close();
  }
});

test("translation storage is service-role only and the release function is untouched", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const grants = (await db.query("select grantee, privilege_type from information_schema.role_table_grants where table_name in ('matter_translation_jobs','matter_translation_events') and grantee in ('anon','authenticated')")).rows;
    assert.deepEqual(grants, []);
    const release = String((await db.query("select pg_get_functiondef('public.record_document_release(uuid,uuid,uuid[])'::regprocedure) d")).rows[0].d);
    assert.doesNotMatch(release, /translation/i, "release policy is not changed by this migration");
  } finally {
    await db.close();
  }
});
