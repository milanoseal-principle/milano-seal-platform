// Alliance management and partner workspace acceptance against the disposable stack.
// Real Auth, real admin/dispatch/alliance APIs and canonical RPCs. The only fixtures are
// (a) the Alliance `operators` account row, which onboarding creates outside these APIs,
// and (b) one assignment created through the canonical assign_dispatch_request RPC so the
// partner-side lifecycle can be exercised without fabricating eligibility evidence.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function exerciseAllianceOperations({ browser, origin, admin, matterId, credentials, accountIds, evidence, users }) {
  const contexts = [];
  const login = async ({ email, password }) => {
    const context = await browser.newContext();
    contexts.push(context);
    const response = await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: { email, password }, maxRedirects: 0 });
    assert.equal(response.status(), 200, "sign-in");
    return context.request;
  };
  const post = (session, path, data = {}, headers = {}) =>
    session.post(origin + path, { headers: { origin, ...headers }, data, maxRedirects: 0 });
  const json = async (response, label) => {
    const body = await response.json().catch(() => ({}));
    assert.ok(response.ok(), `${label} → ${response.status()} ${typeof body.error === "string" ? body.error : ""}`);
    return body;
  };

  try {
    const founderAdmin = await login(credentials.get("release-founder"));
    const partner = await login(credentials.get("alliance-partner"));
    const client = await login(credentials.get("client"));
    const partnerUserId = accountIds.get("alliance-partner");

    evidence.allianceStage = "partner-registration";
    const created = await json(await post(founderAdmin, "/api/admin/operators", {
      full_name: "Synthetic Alliance Partner", email: `partner-profile.${randomUUID()}@example.invalid`,
      state: "FL", city: "Tampa", region: "Gulf Coast",
    }), "create operator profile");
    const profileId = created.operator?.id ?? created.profile?.id ?? created.id;
    assert.ok(profileId, "profile id returned");
    const { data: toolbelt } = await admin.from("operator_compliance_status").select("operator_id").eq("operator_id", profileId);
    assert.equal(toolbelt?.length, 1, "compliance record provisioned with the profile");
    assert.equal((await post(partner, "/api/admin/operators", { full_name: "x", email: "x@example.invalid" })).status(), 403, "partner cannot register partners");

    evidence.allianceStage = "account-binding";
    const { data: account, error: accountError } = await admin.from("operators")
      .insert({ user_id: partnerUserId, email: `alliance-account.${randomUUID()}@example.invalid`, full_name: "Synthetic Alliance Partner", role: "alliance_partner", is_active: true })
      .select("id").single();
    assert.equal(accountError, null);
    assert.equal((await post(partner, `/api/admin/operators/accounts/${account.id}/binding`, { profile_id: profileId })).status(), 403, "partner cannot bind itself");
    await json(await post(founderAdmin, `/api/admin/operators/accounts/${account.id}/binding`, { profile_id: profileId, reason: "Synthetic acceptance binding" }), "bind profile");
    const { data: bound } = await admin.from("operators").select("profile_id").eq("id", account.id).single();
    assert.equal(bound.profile_id, profileId);

    evidence.allianceStage = "qualification";
    await json(await post(founderAdmin, `/api/admin/operators/${profileId}/approve`, { notes: "Synthetic admin approval" }), "approve");
    const eligibility = await json(await post(founderAdmin, `/api/admin/operators/${profileId}/eligibility`), "evaluate eligibility");
    assert.equal(eligibility.eligible, false, "no fabricated identity, compliance or Tool Belt evidence → not eligible");
    assert.ok(Array.isArray(eligibility.blockers) && eligibility.blockers.length > 0);

    evidence.allianceStage = "ineligible-assignment-denial";
    const dispatch = await json(await post(founderAdmin, "/api/dispatch/request", { matter_id: matterId, requested_service: "execution" },
      { "idempotency-key": randomUUID() }), "create dispatch request");
    const dispatchId = dispatch.dispatch?.id;
    assert.ok(dispatchId);
    const denied = await post(founderAdmin, "/api/dispatch/assign", { dispatch_id: dispatchId, operator_id: profileId });
    assert.equal(denied.status(), 403);
    assert.equal((await denied.json()).error, "OPERATOR_NOT_ROUTING_ELIGIBLE");
    const { count: noAssignments } = await admin.from("operator_assignments").select("id", { count: "exact", head: true }).eq("operator_id", profileId);
    assert.equal(noAssignments, 0, "no work assigned to an ineligible partner");
    assert.equal((await post(partner, "/api/dispatch/assign", { dispatch_id: dispatchId, operator_id: profileId })).status(), 403, "partner cannot dispatch");

    evidence.allianceStage = "partner-assignment-lifecycle";
    // Fixture: canonical RPC, bypassing only the eligibility facts we refuse to fabricate.
    const { data: assignedDispatch, error: assignError } = await admin.rpc("assign_dispatch_request", {
      p_dispatch_id: dispatchId, p_operator_id: profileId, p_assigned_by: "acceptance-fixture",
    });
    assert.equal(assignError, null);
    const assignmentId = assignedDispatch.assignment_id;
    assert.ok(assignmentId);

    const jobs = await json(await partner.get(origin + "/api/alliance/jobs", { maxRedirects: 0 }), "partner jobs");
    assert.ok(JSON.stringify(jobs).includes(assignmentId), "bound partner sees its assignment");
    assert.doesNotMatch(JSON.stringify(jobs), /final_total|invoice_|amount_paid|email|phone|client_name/i, "no pricing, margins or client PII");

    const otherEmail = `alliance-other.${randomUUID()}@example.invalid`;
    const otherPassword = randomUUID();
    const otherUser = await admin.auth.admin.createUser({ email: otherEmail, password: otherPassword, email_confirm: true, app_metadata: { role: "alliance_partner" } });
    assert.ok(otherUser.data.user?.id);
    users.push(otherUser.data.user.id);
    await admin.from("operators").insert({ user_id: otherUser.data.user.id, email: otherEmail, full_name: "Other Synthetic Partner", role: "alliance_partner", is_active: true });
    const other = await login({ email: otherEmail, password: otherPassword });
    const otherJobs = await json(await other.get(origin + "/api/alliance/jobs", { maxRedirects: 0 }), "other partner jobs");
    assert.ok(!JSON.stringify(otherJobs).includes(assignmentId), "unbound partner cannot see another partner's assignment");
    const action = (session, body) => post(session, `/api/alliance/jobs/${assignmentId}/action`, body);
    assert.equal((await action(other, { action: "accept" })).status(), 404, "other partner cannot act");
    assert.equal((await action(client, { action: "accept" })).status(), 403, "client cannot act");
    assert.equal((await action(partner, { action: "bogus" })).status(), 422);

    assert.equal((await json(await action(partner, { action: "accept" }), "accept")).dispatch.status, "accepted");
    assert.equal((await action(partner, { action: "decline" })).status(), 409, "cannot decline after accepting");
    await json(await action(partner, { action: "complete" }), "start work");
    const { data: working } = await admin.from("operator_assignments").select("assignment_status").eq("id", assignmentId).single();
    assert.equal(working.assignment_status, "in_progress");
    await json(await action(partner, { action: "complete" }), "complete work");
    const { data: done } = await admin.from("operator_assignments").select("assignment_status,dispatch_confirmed").eq("id", assignmentId).single();
    assert.deepEqual(done, { assignment_status: "completed", dispatch_confirmed: true });
    assert.equal((await action(partner, { action: "complete" })).status(), 409, "completion is not replayed");
    const { data: dispatchAfter } = await admin.from("dispatch_requests").select("status,completed_at").eq("id", dispatchId).single();
    assert.equal(dispatchAfter.status, "completed");
    assert.ok(dispatchAfter.completed_at);
    const refreshed = await json(await partner.get(origin + "/api/alliance/jobs", { maxRedirects: 0 }), "partner jobs after completion");
    assert.ok(JSON.stringify(refreshed).includes(assignmentId), "completed assignment stays visible to its partner");

    evidence.allianceStage = "partner-authority-denial";
    const matterBefore = await admin.from("deals").select("status,is_paid_and_released,payment_confirmed").eq("id", matterId).single();
    for (const [family, path, body] of [
      ["release", `/api/deals/${matterId}/release`, {}],
      ["financial-review", "/api/admin/wise/reconciliation-exceptions", { action: "review_final_balance", eventId: randomUUID(), disposition: "reviewed", notes: "x" }],
      ["pricing", `/api/deals/${matterId}/quote`, { base_price: 1 }],
    ]) {
      const status = (await post(partner, path, body)).status();
      assert.ok([401, 403].includes(status), `partner ${family} denied (got ${status})`);
    }
    const matterAfter = await admin.from("deals").select("status,is_paid_and_released,payment_confirmed").eq("id", matterId).single();
    assert.deepEqual(matterAfter.data, matterBefore.data);

    evidence.allianceOperations = {
      management: ["partner registration via API (compliance record provisioned)", "admin-only binding", "admin approval",
        "eligibility evaluated with blockers (no fabricated evidence)", "dispatch to ineligible partner refused with no assignment"],
      partner: ["bound partner sees own assignment without pricing/PII", "other partner and client denied",
        "accept → start → complete via API", "decline after accept and completion replay rejected", "completed assignment visible"],
      fixtures: ["operators account row", "assignment via canonical assign_dispatch_request"],
      partnerAuthorityDenied: ["release", "financial-review", "pricing"],
      result: "PASS",
    };
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
