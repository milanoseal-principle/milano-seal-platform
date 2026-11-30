import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("a fresh install accepts the canonical notary application insert and mirrors the legacy column", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    await db.query(`insert into notary_applications(full_name, email, phone, state_commissioned, commission_number, ron_authorized,
      ron_platforms_used, blue_notary_experience, remote_online_notary_certification, languages, mobile_notary_available,
      apostille_experience, international_document_experience, shipping_dropoff_access, status)
      values ('Synthetic', 'n@example.invalid', '1', 'Florida', 'X', false, '{}', false, false, '{}', false, false, false, false, 'APPLICATION_RECEIVED')`);
    const row = (await db.query("select state_commissioned, state_of_commission from notary_applications where email = 'n@example.invalid'")).rows[0];
    assert.deepEqual(row, { state_commissioned: "Florida", state_of_commission: "Florida" });
  } finally {
    await db.close();
  }
});
