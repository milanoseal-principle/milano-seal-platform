import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { isCanonicalMatterUuid, logActivity } from "../../lib/activity";

const MATTER_UUID = "3f2b8c1e-9a4d-4e7b-8c21-5d6e7f8a9b0c";
const MATTER_REF = "MS-2026-9747";

type Insert = Record<string, unknown>;

function fakeClient(opts: {
  deals?: Record<string, string>;
  lookupError?: boolean;
  insertError?: boolean;
}) {
  const inserts: Insert[] = [];
  const lookups: string[] = [];
  const client = {
    from(table: string) {
      if (table === "deals") {
        let ref = "";
        const chain = {
          select: () => chain,
          eq: (_col: string, value: string) => {
            ref = value;
            lookups.push(value);
            return chain;
          },
          maybeSingle: async () =>
            opts.lookupError
              ? { data: null, error: { message: "read failed" } }
              : { data: opts.deals?.[ref] ? { id: opts.deals[ref] } : null, error: null },
        };
        return chain;
      }
      if (table === "activity_logs") {
        return {
          insert: async (row: Insert) => {
            if (opts.insertError) {
              return { error: { message: 'invalid input syntax for type uuid: "MS-2026-9747"' } };
            }
            inserts.push(row);
            return { error: null };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { client, inserts, lookups };
}

function silenced<T>(fn: () => Promise<T>) {
  const original = console.error;
  const errors: unknown[][] = [];
  console.error = (...args: unknown[]) => errors.push(args);
  return fn().finally(() => {
    console.error = original;
  }).then((value) => ({ value, errors }));
}

test("canonical UUID is written directly without a reference lookup", async () => {
  const { client, inserts, lookups } = fakeClient({});
  const result = await logActivity(
    { deal_id: MATTER_UUID, action: "created", meta: { matter_reference: MATTER_REF } },
    { client },
  );
  assert.deepEqual(result, { ok: true, dealUuid: MATTER_UUID, correlation: "canonical_uuid" });
  assert.equal(lookups.length, 0);
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].deal_id, MATTER_UUID);
  assert.equal((inserts[0].meta as Record<string, unknown>).matter_reference, MATTER_REF);
});

test("readable Matter reference is resolved to deals.id and never written to the UUID column", async () => {
  const { client, inserts } = fakeClient({ deals: { [MATTER_REF]: MATTER_UUID } });
  const result = await logActivity({ deal_id: MATTER_REF, action: "payment_confirmed" }, { client });
  assert.equal(result.ok, true);
  assert.equal(result.correlation, "resolved_reference");
  assert.equal(inserts[0].deal_id, MATTER_UUID);
  assert.equal((inserts[0].meta as Record<string, unknown>).matter_reference, MATTER_REF);
});

test("missing persisted UUID falls back to meta.matter_reference resolution", async () => {
  const { client, inserts } = fakeClient({ deals: { [MATTER_REF]: MATTER_UUID } });
  const result = await logActivity(
    { deal_id: null, action: "created", meta: { matter_reference: MATTER_REF } },
    { client },
  );
  assert.equal(result.ok, true);
  assert.equal(inserts[0].deal_id, MATTER_UUID);
});

test("unresolvable reference is surfaced, flagged and returned as failure — not silently unlinked", async () => {
  const { client, inserts } = fakeClient({ deals: {} });
  const { value: result, errors } = await silenced(() =>
    logActivity({ deal_id: MATTER_REF, action: "created" }, { client }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, "reference_unresolved");
  assert.equal(inserts.length, 1, "the audit event is still durable");
  assert.equal(inserts[0].deal_id, null);
  assert.deepEqual((inserts[0].meta as Record<string, unknown>).correlation, {
    status: "unresolved",
    reason: "reference_unresolved",
  });
  assert.ok(errors.some((e) => String(e[0]).includes("correlation unresolved")));
});

test("reference lookup failure is reported distinctly", async () => {
  const { client } = fakeClient({ lookupError: true });
  const { value: result } = await silenced(() =>
    logActivity({ deal_id: MATTER_REF, action: "created" }, { client }),
  );
  assert.equal(result.ok === false && result.reason, "reference_lookup_failed");
});

test("insert failure is reported, never thrown and never suppressed", async () => {
  const { client } = fakeClient({ insertError: true });
  const { value: result, errors } = await silenced(() =>
    logActivity({ deal_id: MATTER_UUID, action: "created" }, { client }),
  );
  assert.equal(result.ok === false && result.reason, "insert_failed");
  assert.ok(errors.length > 0);
  const logged = JSON.stringify(errors);
  assert.ok(!/password|token|secret/i.test(logged));
});

test("events without any Matter identity remain explicitly unlinked", async () => {
  const { client, inserts } = fakeClient({});
  const result = await logActivity({ deal_id: null, action: "system" }, { client });
  assert.deepEqual(result, { ok: true, dealUuid: null, correlation: "unlinked" });
  assert.equal(inserts[0].meta, null);
});

test("UUID detection rejects readable references", () => {
  assert.equal(isCanonicalMatterUuid(MATTER_UUID), true);
  assert.equal(isCanonicalMatterUuid(MATTER_REF), false);
  assert.equal(isCanonicalMatterUuid(null), false);
});

test("both intake activity writes use the persisted canonical UUID and persisted reference", () => {
  const source = readFileSync(new URL("../../app/api/intake/core.ts", import.meta.url), "utf8");
  assert.match(source, /deal_id: reviewRowId \?\? null,/);
  assert.match(source, /deal_id: deal\?\.id \?\? null,/);
  assert.equal((source.match(/matter_reference: persistedDealId \?\? deal_id,/g) ?? []).length, 2);
  assert.doesNotMatch(source, /logActivity\(\{\s*deal_id,\s/);
  assert.match(source, /persisted review Matter returned no canonical id/);
});
