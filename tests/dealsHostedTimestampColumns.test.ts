import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("canonical deals carries the hosted timestamp columns that application writers use", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const rows = (await db.query("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='deals' and column_name in ('execution_at','execution_date','delivery_at','executed_at') order by column_name")).rows;
    assert.deepEqual(rows.map(r => r.column_name), ["delivery_at", "executed_at", "execution_at", "execution_date"]);
    for (const row of rows.filter(r => r.column_name !== "executed_at")) {
      assert.deepEqual([row.data_type, row.is_nullable, row.column_default], ["timestamp with time zone", "YES", null], String(row.column_name));
    }
  } finally {
    await db.close();
  }
});
