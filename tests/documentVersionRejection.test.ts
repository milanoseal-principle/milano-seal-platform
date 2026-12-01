import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("rejection is operator-governed, hash-bound, pending-only and keeps immutable history", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const matter = randomUUID(), version = randomUUID(), operator = randomUUID(), outsider = randomUUID();
    await db.query("insert into auth.users(id,email,raw_app_meta_data) values($1,'ops@example.invalid','{\"role\":\"admin_operator\"}'),($2,'client@example.invalid','{\"role\":\"client\"}')", [operator, outsider]);
    await db.query("insert into deals(id,deal_id,email,status) values($1,$2,'m@example.invalid','intake_received')", [matter, "SIM-" + matter]);
    const hash = createHash("sha256").update(version).digest("hex");
    await db.query("insert into document_versions(id,matter_id,stage,file_hash,actor,source_file,storage_path,approval_status) values($1,$2,'intake_upload',$3,'fixture','p','p','pending_review')", [version, matter, hash]);
    const reject = (actor: string, h = hash, reason = "Wrong document submitted for this Matter") =>
      db.query("select public.reject_document_version($1,$2,$3,$4)", [actor, version, h, reason]);
    await assert.rejects(reject(outsider), /GOVERNANCE_FORBIDDEN/);
    await assert.rejects(reject(operator, "0".repeat(64)), /VERSION_REVIEW_TARGET_MISMATCH/);
    await assert.rejects(reject(operator, hash, "short"), /VERSION_REVIEW_TARGET_MISMATCH/);
    await reject(operator);
    assert.equal((await db.query("select approval_status from document_versions where id=$1", [version])).rows[0].approval_status, "rejected");
    await assert.rejects(reject(operator), /VERSION_REVIEW_TARGET_MISMATCH/, "a decided version cannot be re-decided");
    const audit = (await db.query("select count(*)::int n from audit_events where event_type='SECURITY_DOCUMENT_VERSION_REJECTED'")).rows[0].n;
    assert.equal(audit, 1);
  } finally {
    await db.close();
  }
});
