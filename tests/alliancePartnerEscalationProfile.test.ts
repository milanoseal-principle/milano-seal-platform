import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("partner self-service changes contact fields only, with an immutable change log", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const profile = (await db.query("insert into operator_profiles(full_name,email,state,phone) values('Synthetic Partner','p@example.invalid','FL','111') returning id")).rows[0].id;
    const user = randomUUID();
    const change = (c: unknown) => db.query("select public.partner_update_profile($1,$2,$3) r", [profile, user, c]).then(r => r.rows[0].r as Record<string, unknown>);
    assert.equal((await change({ phone: "222", city: "Tampa" })).changed, 2);
    assert.equal((await change({ phone: "222" })).changed, 0, "unchanged values are not logged");
    await assert.rejects(change({ state: "TX" }), /PROFILE_FIELD_NOT_SELF_SERVICE/);
    await assert.rejects(change({ notary_commission_expires: "2099-01-01" }), /PROFILE_FIELD_NOT_SELF_SERVICE/);
    const row = (await db.query("select phone, city, state from operator_profiles where id=$1", [profile])).rows[0];
    assert.deepEqual(row, { phone: "222", city: "Tampa", state: "FL" });
    const log = (await db.query("select field, prior_value, new_value from operator_profile_changes where operator_id=$1 order by field", [profile])).rows;
    assert.deepEqual(log, [{ field: "city", prior_value: null, new_value: "Tampa" }, { field: "phone", prior_value: "111", new_value: "222" }]);
    await assert.rejects(db.query("update operator_profile_changes set new_value='x' where operator_id=$1", [profile]), /PROFILE_CHANGE_HISTORY_IMMUTABLE/);
  } finally {
    await db.close();
  }
});

test("ESCALATION is an accepted partner assignment event", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const def = String((await db.query("select pg_get_constraintdef(oid) d from pg_constraint where conname='operator_assignment_events_event_type_check'")).rows[0].d);
    assert.match(def, /ESCALATION/);
    const fn = String((await db.query("select pg_get_functiondef('public.partner_assignment_report(uuid,uuid,text,text,uuid)'::regprocedure) d")).rows[0].d);
    assert.match(fn, /'escalation'/);
    assert.match(fn, /PARTNER_NOT_IN_GOOD_STANDING/, "standing check retained");
  } finally {
    await db.close();
  }
});
