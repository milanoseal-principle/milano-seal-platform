import { test } from "node:test";
import assert from "node:assert/strict";
import { accountGovernanceError } from "../../lib/auth/accountGovernance";

test("account governance refusals map to their exact code", async () => {
  const cases: Array<[string, string, number]> = [
    ["SELF_GOVERNANCE_FORBIDDEN", "SELF_GOVERNANCE_FORBIDDEN", 403],
    ["GOVERNANCE_FORBIDDEN", "GOVERNANCE_FORBIDDEN", 403],
    ["PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER", "PRIVILEGED_ACCOUNT_REQUIRES_FOUNDER", 403],
    ["LAST_FOUNDER_PROTECTED", "LAST_FOUNDER_PROTECTED", 409],
    ["ACCOUNT_ROLE_NOT_GOVERNABLE", "ACCOUNT_ROLE_NOT_GOVERNABLE", 422],
    ["something unexpected", "ACCOUNT_GOVERNANCE_UNAVAILABLE", 503],
  ];
  for (const [message, code, status] of cases) {
    const response = accountGovernanceError(message);
    assert.equal(response.status, status, message);
    assert.equal((await response.json()).error, code, message);
  }
});
