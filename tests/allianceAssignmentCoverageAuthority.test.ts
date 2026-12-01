import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";
import { coverageRefusalFromError } from "../lib/alliance/assignmentCoverage";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("assign_dispatch_request enforces coverage, standing and commission at the database boundary", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const codes = async (v: string | null) => (await db.query("select public.us_state_code($1) c", [v])).rows[0].c;
    for (const v of ["FL", "fl", "Florida", "US-FL", "Sarasota, Florida", "Sarasota, FL"]) assert.equal(await codes(v), "FL", v);
    for (const v of ["", "Atlantis", "Roma", null]) assert.equal(await codes(v), null, String(v));

    const matter = randomUUID();
    await db.query("insert into deals(id, deal_id, status, execution_truth) values ($1,$2,'intake_received',$3)", [matter, "MS-COV-" + matter.slice(0, 5),
      { notarization_requirement: "required", execution_location: "Tampa, Florida" }]);
    const profile = String((await db.query("insert into operator_profiles(full_name,email,state,secondary_states,onboarding_status) values('Synthetic Partner','cov@example.invalid','GA',array['Alabama'],'compliance_review') returning id")).rows[0].id);
    const dispatch = String((await db.query("insert into dispatch_requests(matter_id, requested_by_role, idempotency_key) values ($1,'operator',$2) returning id", [matter, randomUUID()])).rows[0].id);
    const assign = () => db.query("select (public.assign_dispatch_request($1,$2,'synthetic-founder')).status s", [dispatch, profile]);
    const refusal = async () => {
      try { await assign(); return null; } catch (error) { return coverageRefusalFromError((error as Error).message); }
    };
    assert.deepEqual(await refusal(), ["PARTNER_NOT_IN_GOOD_STANDING", "OUTSIDE_OPERATOR_COVERAGE", "COMMISSION_EXPIRATION_UNVERIFIED"]);
    await db.query("update operator_profiles set onboarding_status='approved', secondary_states=array['Florida'], notary_commission_expires=now() - interval '1 day' where id=$1", [profile]);
    assert.deepEqual(await refusal(), ["COMMISSION_EXPIRED"]);
    await db.query("update deals set execution_truth = jsonb_build_object('notarization_requirement','required','execution_location','Somewhere') where id=$1", [matter]);
    await db.query("update operator_profiles set notary_commission_expires=now() + interval '1 year' where id=$1", [profile]);
    assert.deepEqual(await refusal(), ["EXECUTION_JURISDICTION_UNRESOLVED"], "nothing inferred from an unresolved location");
    assert.equal((await db.query("select count(*)::int n from operator_assignments where operator_id=$1", [profile])).rows[0].n, 0, "refusals write no assignment");

    await db.query("update deals set execution_truth = jsonb_build_object('notarization_requirement','required','notary_jurisdiction','US-FL') where id=$1", [matter]);
    assert.equal((await assign()).rows[0].s, "offered", "covered, approved, current commission → offered");

    // Reassignment goes through the same RPC: a suspended partner is refused even on the idempotent replay path.
    await db.query("update operator_profiles set onboarding_status='suspended' where id=$1", [profile]);
    assert.deepEqual(await refusal(), ["PARTNER_NOT_IN_GOOD_STANDING"]);
    const fn = String((await db.query("select pg_get_functiondef('public.assign_dispatch_request(uuid,uuid,text)'::regprocedure) d")).rows[0].d);
    assert.match(fn, /operator_profiles where id = p_operator_id for share/, "profile row locked against concurrent change");
    const grants = (await db.query("select has_function_privilege('authenticated','public.assign_dispatch_request(uuid,uuid,text)','execute') a, has_function_privilege('anon','public.assign_dispatch_request(uuid,uuid,text)','execute') b")).rows[0];
    assert.deepEqual(grants, { a: false, b: false });
  } finally {
    await db.close();
  }
});
