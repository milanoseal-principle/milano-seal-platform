import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();

test("govern_account: governed role and status changes with privileged, self and last-founder protection", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const account = async (role: string | null, disabled = false) => {
      const id = randomUUID();
      const meta = role ? { role, ...(disabled ? { disabled: true } : {}) } : {};
      await db.query("insert into auth.users(id,email,raw_app_meta_data) values($1,$2,$3)", [id, `${id.slice(0, 8)}@example.invalid`, meta]);
      return id;
    };
    const govern = (actor: string, target: string, role: string | null, disabled: boolean | null, reason = "Synthetic governance review") =>
      db.query("select public.govern_account($1,$2,$3,$4,$5) r", [actor, target, role, disabled, reason]).then(r => r.rows[0].r as Record<string, unknown>);
    const meta = async (id: string) => (await db.query("select raw_app_meta_data m from auth.users where id=$1", [id])).rows[0].m as Record<string, unknown>;

    const founder = await account("founder_admin");
    const admin = await account("admin_operator");
    const va = await account("virtual_assistant");
    const client = await account("client");
    const outsider = await account("alliance_partner");

    await assert.rejects(govern(outsider, va, "va_manager", null), /GOVERNANCE_FORBIDDEN/, "non-governor refused");
    await assert.rejects(govern(admin, va, "va_manager", null, "short"), /ACCOUNT_GOVERNANCE_REASON_REQUIRED/);
    await assert.rejects(govern(admin, admin, "va_manager", null), /SELF_GOVERNANCE_FORBIDDEN/);
    await assert.rejects(govern(admin, va, "superuser", null), /ACCOUNT_ROLE_NOT_GOVERNABLE/, "unknown role never stored");
    await assert.rejects(govern(admin, va, "admin_operator", null), /PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER/, "administrator cannot grant admin");
    await assert.rejects(govern(admin, founder, null, true), /PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER/, "administrator cannot disable a founder");
    await assert.rejects(govern(randomUUID(), va, "va_manager", null), /GOVERNANCE_FORBIDDEN/);

    const promoted = await govern(admin, va, "va_manager", null);
    assert.deepEqual([promoted.changed, promoted.action, promoted.role], [true, "ROLE_CHANGED", "va_manager"]);
    assert.equal((await meta(va)).role, "va_manager");
    assert.equal((await govern(admin, va, "va_manager", null)).changed, false, "no-op is not logged");

    const disabled = await govern(admin, client, null, true);
    assert.deepEqual([disabled.action, disabled.disabled], ["DISABLED", true]);
    assert.equal((await meta(client)).disabled, true);
    assert.equal((await meta(client)).role, "client", "disabling keeps the role");
    await assert.rejects(govern(client, va, null, true), /GOVERNANCE_FORBIDDEN/);
    assert.equal((await govern(admin, client, null, false)).action, "ENABLED");

    await assert.rejects(govern(admin, founder, "client", null), /PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER/);
    const secondFounder = await account("founder_admin");
    assert.equal((await govern(founder, admin, "ops_manager", null)).role, "ops_manager", "founder changes an administrator role");
    assert.equal((await govern(founder, secondFounder, null, true)).action, "DISABLED", "another founder can be disabled while one remains");
    await assert.rejects(govern(secondFounder, founder, null, true), /GOVERNANCE_FORBIDDEN/, "a disabled founder cannot act");
    const ops = await account("ops_manager");
    await assert.rejects(govern(ops, founder, null, true), /PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER/);
    const third = await account("founder_admin");
    assert.equal((await govern(third, founder, "admin_operator", null)).action, "ROLE_CHANGED", "demotion allowed while another founder remains");
    await assert.rejects(govern(founder, third, null, true), /PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER/, "demoted founder lost founder authority");
    const restore = await govern(third, founder, "founder_admin", null);
    assert.equal(restore.role, "founder_admin");
    const history = (await db.query("select action, prior_role, new_role, reason from account_governance_events where target_id=$1 order by created_at", [va])).rows;
    assert.deepEqual(history, [{ action: "ROLE_CHANGED", prior_role: "virtual_assistant", new_role: "va_manager", reason: "Synthetic governance review" }]);
    await assert.rejects(db.query("update account_governance_events set reason='rewritten history' where target_id=$1", [va]), /ACCOUNT_GOVERNANCE_HISTORY_IMMUTABLE/);
    await assert.rejects(db.query("delete from account_governance_events where target_id=$1", [va]), /ACCOUNT_GOVERNANCE_HISTORY_IMMUTABLE/);
    const audit = Number((await db.query("select count(*) n from audit_events where event_type like 'ACCOUNT_GOVERNANCE_%'")).rows[0].n);
    const events = Number((await db.query("select count(*) n from account_governance_events")).rows[0].n);
    assert.equal(audit, events, "every governed change is audited");
    const grants = (await db.query("select has_function_privilege('authenticated','public.govern_account(uuid,uuid,text,boolean,text)','execute') a, has_table_privilege('authenticated','public.account_governance_events','select') b")).rows[0];
    assert.deepEqual(grants, { a: false, b: false });
  } finally {
    await db.close();
  }
});

test("govern_account: the last active founder can be neither demoted nor disabled", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const make = async (role: string) => {
      const id = randomUUID();
      await db.query("insert into auth.users(id,email,raw_app_meta_data) values($1,$2,$3)", [id, `${id.slice(0, 8)}@example.invalid`, { role }]);
      return id;
    };
    const a = await make("founder_admin");
    const b = await make("founder_admin");
    const govern = (actor: string, target: string, role: string | null, disabled: boolean | null) =>
      db.query("select public.govern_account($1,$2,$3,$4,'Synthetic founder continuity review') r", [actor, target, role, disabled]);
    await govern(a, b, "admin_operator", null);
    // b is now an administrator; a is the last founder and b cannot touch it (privileged), nor can a act on itself.
    await assert.rejects(govern(b, a, null, true), /PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER/);
    await assert.rejects(govern(a, a, null, true), /SELF_GOVERNANCE_FORBIDDEN/);
    const c = await make("founder_admin");
    await govern(c, a, null, true);
    await assert.rejects(govern(a, c, null, true), /GOVERNANCE_FORBIDDEN/, "disabled founder cannot act");
    await assert.rejects(govern(c, c, "client", null), /SELF_GOVERNANCE_FORBIDDEN/);
    const fn = String((await db.query("select pg_get_functiondef('public.govern_account(uuid,uuid,text,boolean,text)'::regprocedure) d")).rows[0].d);
    assert.match(fn, /LAST_FOUNDER_PROTECTED/);
    assert.match(fn, /order by u\.id for update/, "founder rows locked before the count");
  } finally {
    await db.close();
  }
});
