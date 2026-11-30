import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("dashboard-shaped inserts (authority_name only) succeed and both names stay in step", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const created = (await db.query("insert into receiving_authorities(authority_name, authority_type, country) values('Comune Sintetico','comune','Italy') returning id, name, authority_name")).rows[0];
    assert.deepEqual([created.name, created.authority_name], ["Comune Sintetico", "Comune Sintetico"]);
    const legacy = (await db.query("insert into receiving_authorities(name, authority_type, country) values('Legacy Name','court','Italy') returning authority_name")).rows[0];
    assert.equal(legacy.authority_name, "Legacy Name");
    const renamed = (await db.query("update receiving_authorities set authority_name='Comune Rinominato' where id=$1 returning name", [created.id])).rows[0];
    assert.equal(renamed.name, "Comune Rinominato");
    await assert.rejects(db.query("insert into receiving_authorities(authority_type, country) values('comune','Italy')"), /null value|not-null/i);
  } finally {
    await db.close();
  }
});
