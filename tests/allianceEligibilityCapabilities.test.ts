import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; exec: (sql: string) => Promise<unknown>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();
const MIGRATION = "20261130100000_alliance_operator_eligibility_capabilities.sql";

test("fresh install provisions the Tool Belt and evaluates routing eligibility with blockers", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const id = randomUUID();
    await db.query("insert into operator_profiles(id, full_name, email, state) values ($1, 'Synthetic', 'synthetic@example.invalid', 'FL')", [id]);
    await db.query("insert into operator_compliance_status(operator_id) values ($1)", [id]);
    await db.query("select public.provision_operator_toolbelt($1)", [id]);
    const tools = (await db.query("select count(*)::int n from operator_toolbelt_status where operator_id = $1", [id])).rows[0].n;
    assert.equal(tools, 10);
    assert.equal((await db.query("select public.evaluate_operator_eligibility($1) ok", [id])).rows[0].ok, false);
    const row = (await db.query("select eligible, blockers, toolbelt_score from operator_routing_eligibility where operator_id = $1", [id])).rows[0];
    assert.equal(row.eligible, false);
    const blockers = row.blockers as string[];
    for (const b of ["Onboarding not complete", "Identity not verified", "Compliance review incomplete", "Admin approval pending", "Availability state: OFFLINE"]) {
      assert.ok(blockers.includes(b), b);
    }
    assert.ok(blockers.some(b => b.startsWith("Tool Belt at 0%")));

    // A genuinely complete synthetic profile becomes eligible (no blockers).
    await db.query("update operator_profiles set onboarding_status = 'approved', identity_verified = true, admin_approved = true where id = $1", [id]);
    await db.query("update operator_compliance_status set compliance_ready = true where operator_id = $1", [id]);
    await db.query("update operator_toolbelt_status set status = 'verified' where operator_id = $1", [id]);
    await db.query("insert into operator_availability_log(operator_id, availability) values ($1, 'AVAILABLE')", [id]);
    assert.equal((await db.query("select public.evaluate_operator_eligibility($1) ok", [id])).rows[0].ok, true);
    assert.equal((await db.query("select availability from operator_current_availability where operator_id = $1", [id])).rows[0].availability, "AVAILABLE");
  } finally {
    await db.close();
  }
});

test("the capability migration is a no-op when the objects already exist (hosted)", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const before = (await db.query("select md5(pg_get_functiondef('public.evaluate_operator_eligibility(uuid)'::regprocedure)) h")).rows[0].h;
    await db.exec(readFileSync(`supabase/migrations/${MIGRATION}`, "utf8"));
    const after = (await db.query("select md5(pg_get_functiondef('public.evaluate_operator_eligibility(uuid)'::regprocedure)) h")).rows[0].h;
    assert.equal(after, before, "existing definition preserved");
    assert.equal((await db.query("select count(*)::int n from toolbelt_item_definitions")).rows[0].n, 10, "seed is idempotent");
    const grants = (await db.query(`select r.rolname, has_function_privilege(r.rolname, 'public.evaluate_operator_eligibility(uuid)'::regprocedure, 'execute') allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role')`)).rows;
    for (const g of grants) assert.equal(g.allowed, g.rolname === "service_role", String(g.rolname));
  } finally {
    await db.close();
  }
});
