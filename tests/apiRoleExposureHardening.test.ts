import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();
const hardened = ["apostille_records", "clients", "document_approval_events", "document_identifier_checks", "event_ledger", "execution_records",
  "execution_safety_checks", "final_release_reviews", "identifier_confirmation_events", "identifier_locks", "legacy_client_credits", "matter_documents",
  "matters", "partner_messages", "payment_records", "relationship_sources", "shipment_records", "signers", "terms_acceptances", "toolbelt_item_definitions"];

test("formerly exposed tables have RLS, no open policy and no API-role grants", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const rls = (await db.query("select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relname = any($1) and relrowsecurity", [hardened])).rows.map(r => r.relname).sort();
    assert.deepEqual(rls, [...hardened].sort());
    const open = (await db.query("select tablename, policyname from pg_policies where schemaname='public' and tablename = any($1) and coalesce(qual, with_check, 'true') = 'true'", [hardened])).rows;
    assert.deepEqual(open, []);
    const grants = (await db.query("select distinct table_name from information_schema.role_table_grants where table_schema='public' and table_name = any($1) and grantee in ('anon','authenticated','PUBLIC')", [hardened])).rows;
    assert.deepEqual(grants, []);
    const kept = (await db.query("select tablename, policyname, cmd from pg_policies where tablename in ('compliance_rules','ux_learning_events') order by 1,2")).rows.map(r => `${r.tablename}:${r.cmd}`);
    assert.ok(kept.includes("ux_learning_events:INSERT"), "telemetry insert policy kept");
  } finally {
    await db.close();
  }
});
