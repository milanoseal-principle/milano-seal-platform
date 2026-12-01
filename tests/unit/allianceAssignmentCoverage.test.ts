import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateAssignmentCoverage, usStateCode } from "../../lib/alliance/assignmentCoverage";

const notarial = (location: string) => ({ execution_truth: { notarization_requirement: "required", execution_location: location } });
const now = new Date("2026-12-01T00:00:00Z");

test("state normalization accepts codes, names and city/state forms only", () => {
  for (const value of ["FL", "fl", "Florida", "US-FL", "Sarasota, Florida", "Sarasota, FL"]) assert.equal(usStateCode(value), "FL", value);
  for (const value of ["", "Atlantis", "Roma", null]) assert.equal(usStateCode(value), null, String(value));
});

test("assignment requires coverage of the execution state and a current commission", () => {
  const operator = { state: "Florida", secondary_states: ["GA"], notary_commission_expires: "2030-01-01T00:00:00Z" };
  assert.deepEqual(evaluateAssignmentCoverage(operator, notarial("Sarasota, Florida"), now).blockers, []);
  assert.deepEqual(evaluateAssignmentCoverage(operator, notarial("Atlanta, GA"), now).blockers, [], "secondary state covered");
  assert.deepEqual(evaluateAssignmentCoverage(operator, notarial("Austin, Texas"), now).blockers, ["OUTSIDE_OPERATOR_COVERAGE"]);
  assert.deepEqual(evaluateAssignmentCoverage(operator, notarial("Somewhere"), now).blockers, ["EXECUTION_JURISDICTION_UNRESOLVED"]);
  assert.deepEqual(evaluateAssignmentCoverage({ ...operator, notary_commission_expires: "2026-11-30T00:00:00Z" }, notarial("Sarasota, FL"), now).blockers, ["COMMISSION_EXPIRED"]);
  assert.deepEqual(evaluateAssignmentCoverage({ ...operator, notary_commission_expires: null }, notarial("Sarasota, FL"), now).blockers, ["COMMISSION_EXPIRATION_UNVERIFIED"]);
  assert.deepEqual(evaluateAssignmentCoverage({ state: null, secondary_states: null }, notarial("Sarasota, FL"), now).blockers.includes("OUTSIDE_OPERATOR_COVERAGE"), true);
});

test("non-notarial assignments still need coverage but not a commission", () => {
  const courierOnly = { execution_truth: { notarization_requirement: "not_required", execution_location: "Tampa, FL" } };
  assert.deepEqual(evaluateAssignmentCoverage({ state: "FL" }, courierOnly, now).blockers, []);
});
