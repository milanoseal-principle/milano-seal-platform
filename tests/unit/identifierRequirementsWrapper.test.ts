import assert from "node:assert/strict";
import test from "node:test";
import { evaluateIdentifierRequirement } from "@/lib/identifiers/requirements";

const client = (data: unknown, error: unknown = null) => {
  const calls: Record<string, unknown>[] = [];
  return { calls, rpc: async (_fn: string, args: Record<string, unknown>) => { calls.push(args); return { data, error }; } };
};

test("destination names resolve through the canonical registry to ISO2", async () => {
  const c = client({ classification: "REVIEW_REQUIRED", release_effect: "GOVERNED_REVIEW", reasons: ["POLICY_NOT_APPROVED"], policy_key: "IT.codice_fiscale.banking", policy_version: 1, approval_status: "proposed" });
  const decision = await evaluateIdentifierRequirement(c, { destination: "Italy", identifierType: "codice_fiscale", transactionType: "banking" });
  assert.equal(c.calls[0].p_destination_iso2, "IT");
  assert.equal(decision.releaseEffect, "GOVERNED_REVIEW");
});

test("unresolved destinations and read failures fail to governed review, never to a bypass", async () => {
  const c = client(null);
  assert.deepEqual((await evaluateIdentifierRequirement(c, { destination: "Atlantis", identifierType: "codice_fiscale" })).releaseEffect, "GOVERNED_REVIEW");
  assert.equal(c.calls.length, 0);
  const failing = client(null, { message: "down" });
  const decision = await evaluateIdentifierRequirement(failing, { destination: "IT", identifierType: "codice_fiscale" });
  assert.deepEqual([decision.classification, decision.releaseEffect, decision.reasons], ["UNKNOWN", "GOVERNED_REVIEW", ["REQUIREMENT_EVALUATION_UNAVAILABLE"]]);
});
