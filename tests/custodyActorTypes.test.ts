import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();
const declared = [...readFileSync("lib/custodyLedger.ts", "utf8").match(/export type ActorType =([^;]+);/)![1].matchAll(/"([a-z_]+)"/g)].map(m => m[1]);

test("every custody ActorType the application can send is admitted by the ledger", async () => {
  assert.deepEqual(declared, ["system", "operator", "courier", "client", "alliance"]);
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const matter = randomUUID();
    await db.query("insert into deals(id,deal_id,email,status) values($1,$2,'custody@example.invalid','intake_received')", [matter, "SIM-" + matter]);
    const append = (actor_type: string) => db.query("select append_custody_event($1, null) r", [{ deal_id: matter, event: "COURIER_UPDATE_RECEIVED", actor_type, actor_id: null, location: null, method: null, status: null, notes: "fixture", metadata: {} }]);
    for (const type of declared) assert.ok((await append(type)).rows[0].r, type);
    for (const refused of ["notary", "recipient", "state"]) await assert.rejects(append(refused), /custody_ledger_actor_type_check/, refused);
  } finally {
    await db.close();
  }
});
