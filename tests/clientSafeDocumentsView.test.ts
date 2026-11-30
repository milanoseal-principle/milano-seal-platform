import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("client-safe documents view matches hosted columns, hides internal files and is service-role only", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const columns = (await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='client_safe_documents_view' order by column_name")).rows.map(r => r.column_name);
    assert.deepEqual(columns, ["document_id", "document_label", "is_internal_only", "matter_id", "uploaded_at", "verification_status"]);
    const matter = randomUUID();
    await db.query("insert into deals(id,deal_id,email,status) values($1,$2,'vault@example.invalid','intake_received')", [matter, "SIM-" + matter]);
    await db.query("insert into files(deal_id,name,filename,storage_path,is_internal) values($1,'Client copy','a.pdf','m/a.pdf',false),($1,'Operator note','b.pdf','m/b.pdf',true)", [matter]);
    const rows = (await db.query("select document_label, verification_status from client_safe_documents_view where matter_id=$1", [matter])).rows;
    assert.deepEqual(rows, [{ document_label: "Client copy", verification_status: "pending" }]);
    const grants = (await db.query("select grantee from information_schema.role_table_grants where table_name='client_safe_documents_view' and grantee in ('anon','authenticated','PUBLIC')")).rows;
    assert.deepEqual(grants, []);
  } finally {
    await db.close();
  }
});
