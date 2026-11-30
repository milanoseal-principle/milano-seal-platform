import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

import { isolatedCanonicalDatabase } from "../scripts/certification/shared.mjs";

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };
const files = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")).sort();
const evaluate = async (db: Db, args: Record<string, string | null>) => (await db.query(
  "select public.evaluate_identifier_requirement($1,$2,$3,$4,$5,$6,$7,$8) r",
  [args.dest ?? "IT", args.id ?? "codice_fiscale", args.family ?? null, args.tx ?? null, args.authority ?? null, args.use ?? null, args.applicant ?? null, args.origin ?? null],
)).rows[0].r as Record<string, unknown>;

test("seeded Italian policies are proposed only, so every outcome is governed review", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    const seeded = (await db.query("select approval_status, count(*)::int n from identifier_requirement_policies where destination_iso2 = 'IT' group by 1")).rows;
    assert.deepEqual(seeded, [{ approval_status: "proposed", n: 12 }]);
    for (const tx of ["real_estate_purchase", "inheritance_acceptance", "banking", "university_enrollment"]) {
      const r = await evaluate(db, { tx });
      assert.equal(r.classification, "REVIEW_REQUIRED", tx);
      assert.equal(r.release_effect, "GOVERNED_REVIEW");
      assert.equal(r.policy_classification, "REQUIRED");
      assert.ok((r.reasons as string[]).includes("POLICY_NOT_APPROVED"));
      assert.equal(r.production_release_gate, "UNCHANGED");
    }
    const unknown = await evaluate(db, { tx: "tourism" });
    assert.deepEqual([unknown.classification, unknown.release_effect], ["UNKNOWN", "GOVERNED_REVIEW"], "no applicable policy never bypasses");
    const otherCountry = await evaluate(db, { dest: "FR", tx: "real_estate_purchase" });
    assert.equal(otherCountry.classification, "UNKNOWN", "destination alone establishes nothing");
  } finally {
    await db.close();
  }
});

test("approved policies take effect; the most specific applicable policy wins; NOT_REQUIRED needs approval", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    await db.query("update identifier_requirement_policies set approval_status='approved', approved_by='synthetic-compliance', approved_at=now(), verified_at='2026-11-30', verified_by='synthetic-compliance' where policy_key='IT.codice_fiscale.real_estate_purchase'");
    const required = await evaluate(db, { tx: "real_estate_purchase" });
    assert.deepEqual([required.classification, required.release_effect], ["REQUIRED", "BLOCK_UNTIL_IDENTIFIER_VERIFIED"]);
    assert.match(String(required.source_url), /^https:\/\/consmiami\.esteri\.it\//);

    // A proposed NOT_REQUIRED for vital records has no effect until approved.
    await db.query("insert into identifier_requirement_policies(policy_key,destination_iso2,identifier_type,document_family,receiving_authority,classification,source_url) values ('IT.codice_fiscale.vital_record.comune','IT','codice_fiscale','vital_record','comune','NOT_REQUIRED','https://example.invalid/synthetic-source')");
    const proposed = await evaluate(db, { family: "vital_record", authority: "comune" });
    assert.deepEqual([proposed.classification, proposed.release_effect], ["REVIEW_REQUIRED", "GOVERNED_REVIEW"]);
    await db.query("update identifier_requirement_policies set approval_status='approved', approved_by='synthetic-compliance', approved_at=now(), verified_at='2026-11-30' where policy_key='IT.codice_fiscale.vital_record.comune'");
    const exempt = await evaluate(db, { family: "vital_record", authority: "comune" });
    assert.deepEqual([exempt.classification, exempt.release_effect], ["NOT_REQUIRED", "NO_IDENTIFIER_GATE"], "more specific approved policy wins");
    const otherAuthority = await evaluate(db, { family: "vital_record", authority: "consulate" });
    assert.equal(otherAuthority.release_effect, "GOVERNED_REVIEW", "the exemption is authority-specific");
  } finally {
    await db.close();
  }
});

test("policy integrity constraints and service-role-only access", async () => {
  const db = (await isolatedCanonicalDatabase(files)) as Db;
  try {
    await assert.rejects(db.query("insert into identifier_requirement_policies(policy_key,destination_iso2,identifier_type,classification) values ('x','IT','codice_fiscale','REQUIRED')"), /identifier_policy_source_required/);
    await assert.rejects(db.query("update identifier_requirement_policies set approval_status='approved' where policy_key='IT.codice_fiscale.banking'"), /identifier_policy_approval_complete/);
    await assert.rejects(db.query("select public.evaluate_identifier_requirement('Italy','codice_fiscale')"), /IDENTIFIER_REQUIREMENT_INPUT_INVALID/);
    for (const role of ["anon", "authenticated"]) {
      await db.query("set role " + role);
      try {
        await assert.rejects(db.query("select public.evaluate_identifier_requirement('IT','codice_fiscale')"), /permission denied/);
        await assert.rejects(db.query("select * from identifier_requirement_policies"), /permission denied/);
      } finally {
        await db.query("reset role");
      }
    }
  } finally {
    await db.close();
  }
});

test("the production release gate is unchanged by this authority", async () => {
  const { readFileSync } = await import("node:fs");
  const migration = readFileSync("supabase/migrations/20261130140000_identifier_requirement_policies.sql", "utf8");
  const executable = migration.split("\n").map(line => line.replace(/--.*$/, "")).join("\n");
  assert.doesNotMatch(executable, /record_document_release/i, "the release function is not redefined or altered");
});
