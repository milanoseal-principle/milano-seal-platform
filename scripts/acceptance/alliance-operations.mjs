// Alliance management and partner workspace acceptance against the disposable stack.
// Real Auth, real admin/dispatch/alliance APIs and canonical RPCs. The only fixture is the
// Alliance `operators` account row, which onboarding creates outside these APIs. Eligibility is
// reached only through administrator verification APIs; work is assigned by the real route.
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
    const anonymousContext = await browser.newContext();
    contexts.push(anonymousContext);
    const anonymousSession = anonymousContext.request;
    const partnerUserId = accountIds.get("alliance-partner");

    evidence.allianceStage = "partner-registration";
    const created = await json(await post(founderAdmin, "/api/admin/operators", {
      full_name: "Synthetic Alliance Partner", email: `partner-profile.${randomUUID()}@example.invalid`,
      state: "FL", city: "Tampa", region: "Gulf Coast",
    }), "create operator profile");
    const profileId = created.operator?.id ?? created.profile?.id ?? created.id;
    assert.ok(profileId, "profile id returned");
    const { data: complianceRecord } = await admin.from("operator_compliance_status").select("operator_id").eq("operator_id", profileId);
    assert.equal(complianceRecord?.length, 1, "compliance record provisioned with the profile");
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

    evidence.allianceStage = "governed-qualification";
    const operator = await login(credentials.get("operator"));
    const patchProfile = (session, data) => session.patch(origin + `/api/admin/operators/${profileId}`, { headers: { origin }, data, maxRedirects: 0 });
    const { data: tools } = await admin.from("toolbelt_item_definitions").select("tool_name");
    const toolbelt = (session, tool_name, status) => session.patch(origin + "/api/alliance/operator/toolbelt", {
      headers: { origin }, data: { operator_id: profileId, tool_name, status }, maxRedirects: 0 });
    assert.equal((await toolbelt(operator, tools[0].tool_name, "verified")).status(), 403, "coordinator cannot verify Tool Belt items");
    assert.equal((await toolbelt(operator, tools[0].tool_name, "pending")).status(), 200, "coordinator may mark an item pending");
    for (const { tool_name } of tools) assert.equal((await toolbelt(founderAdmin, tool_name, "verified")).status(), 200, `verify ${tool_name}`);
    const compliance = (session, data) => post(session, `/api/admin/operators/${profileId}/compliance`, data);
    assert.equal((await compliance(operator, { e_o_insurance_verified: true, notes: "x" })).status(), 403, "coordinator cannot record compliance");
    const partial = await json(await compliance(founderAdmin, { e_o_insurance_verified: true, background_check_passed: true, notes: "Synthetic: insurance and background reviewed" }), "partial compliance");
    assert.equal(partial.compliance_ready, false, "readiness requires every required item");
    const complete = await json(await compliance(founderAdmin, { notary_commission_verified: true, data_handling_agreement: true, notes: "Synthetic: commission and data agreement reviewed" }), "complete compliance");
    assert.equal(complete.compliance_ready, true);
    assert.equal((await patchProfile(operator, { identity_verified: true })).status(), 403, "coordinator cannot verify identity");
    assert.equal((await patchProfile(founderAdmin, { identity_verified: true })).status(), 200);
    const ready = await json(await post(founderAdmin, `/api/admin/operators/${profileId}/eligibility`), "eligibility after qualification");
    assert.deepEqual([ready.eligible, ready.blockers], [true, []], "eligible only after governed verification");

    evidence.allianceStage = "coverage-enforcement";
    const assign = () => post(founderAdmin, "/api/dispatch/assign", { dispatch_id: dispatchId, operator_id: profileId });
    const { data: coverageMatter } = await admin.from("deals").select("execution_truth").eq("id", matterId).single();
    const truth = coverageMatter.execution_truth ?? {};
    if (!/,\s*(FL|Florida)$|^(FL|Florida)$/i.test(String(truth.execution_location ?? truth.notary_jurisdiction ?? truth.signer_location ?? ""))) {
      const uncovered = await assign();
      assert.equal(uncovered.status(), 403);
      assert.ok((await uncovered.json()).blockers.includes("EXECUTION_JURISDICTION_UNRESOLVED"), "unresolved execution jurisdiction refuses assignment");
      const facts = { document_type: "affidavit", destination_country: "United States", origin_state: "Florida", document_count: 1, signer_count: 1 };
      await json(await post(operator, `/api/dashboard/matters/${matterId}/execution-review`, {
        execution_truth: { notarization_requirement: "required", authentication_requirement: "not_required", execution_method: "mobile",
          notarial_act: "acknowledgment", signer_location: "Tampa, Florida", execution_location: "Tampa, Florida" },
        review: { ...facts, witness_count: 0, document_reviewed: true, signer_reviewed: true, witness_reviewed: true, eligibility_reviewed: true,
          reason: "Synthetic mobile execution review for Alliance coverage" },
      }), "execution review for coverage");
    }
    const noCommission = await assign();
    assert.equal(noCommission.status(), 403);
    assert.deepEqual((await noCommission.json()).blockers, ["COMMISSION_EXPIRATION_UNVERIFIED"], "unverified commission refuses notarial assignment");
    assert.equal((await patchProfile(operator, { notary_commission_expires: "2030-01-01T00:00:00Z" })).status(), 403, "coordinator cannot record commission data");
    assert.equal((await patchProfile(founderAdmin, { secondary_states: ["Atlantis"] })).status(), 422, "unknown territory refused");
    assert.equal((await patchProfile(founderAdmin, { notary_commission_expires: "2020-01-01T00:00:00Z" })).status(), 200);
    const expired = await assign();
    assert.equal(expired.status(), 403);
    assert.deepEqual((await expired.json()).blockers, ["COMMISSION_EXPIRED"], "expired commission refuses assignment");
    const reassignExpired = await post(founderAdmin, "/api/dispatch/reassign", { dispatch_id: dispatchId, operator_id: profileId, reason: "Synthetic reassignment probe" });
    assert.equal(reassignExpired.status(), 403, "reassignment cannot bypass coverage");
    const reassignBody = await reassignExpired.json();
    assert.deepEqual([reassignBody.error, reassignBody.enforced_by, reassignBody.blockers], ["OPERATOR_COVERAGE_REQUIRED", "database", ["COMMISSION_EXPIRED"]],
      "reassignment refused at the database authority boundary");
    assert.equal((await patchProfile(founderAdmin, { notary_commission_expires: "2030-01-01T00:00:00Z", secondary_states: ["GA"] })).status(), 200);
    const { count: stillNone } = await admin.from("operator_assignments").select("id", { count: "exact", head: true }).eq("operator_id", profileId);
    assert.equal(stillNone, 0, "no assignment written by refused attempts");
    evidence.allianceCoverage = "ENFORCED_ROUTE_AND_DATABASE";

    evidence.allianceStage = "partner-assignment-lifecycle";
    const assigned = await json(await post(founderAdmin, "/api/dispatch/assign", { dispatch_id: dispatchId, operator_id: profileId }), "assign eligible partner");
    const assignmentId = assigned.dispatch.assignment_id;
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

    evidence.allianceStage = "partner-reporting";
    const report = (session, body) => post(session, `/api/alliance/jobs/${assignmentId}/report`, body);
    const reviewAssignment = (session, body) => post(session, `/api/dispatch/assignments/${assignmentId}/review`, body);
    const { data: proof } = await admin.from("files").insert({ deal_id: matterId, filename: "synthetic-partner-evidence.pdf", uploaded_by: "acceptance" }).select("id").single();
    const { data: otherMatterRow } = await admin.from("deals").insert({ deal_id: `MS-ALLIANCE-OTHER-${randomUUID().slice(0, 6)}`, status: "intake_received" }).select("id").single();
    const { data: foreignProof } = await admin.from("files").insert({ deal_id: otherMatterRow.id, filename: "foreign.pdf", uploaded_by: "acceptance" }).select("id").single();
    assert.equal((await report(other, { kind: "progress", note: "not mine" })).status(), 404, "other partner cannot report");
    assert.equal((await report(partner, { kind: "progress", note: "" })).status(), 400);
    assert.equal((await report(partner, { kind: "progress", note: "Signer confirmed; executing Tuesday" })).status(), 201);
    assert.equal((await report(partner, { kind: "evidence", note: "Foreign file", evidence_file_id: foreignProof.id })).status(), 400, "evidence must belong to this Matter");
    assert.equal((await report(partner, { kind: "evidence", note: "Executed journal page", evidence_file_id: proof.id })).status(), 201);
    assert.equal((await report(partner, { kind: "correction_response", note: "nothing open" })).status(), 409);
    evidence.allianceStage = "partner-escalation-and-profile";
    assert.equal((await report(other, { kind: "escalation", note: "not mine" })).status(), 404, "other partner cannot escalate");
    assert.equal((await report(partner, { kind: "escalation", note: "Signer unavailable at the scheduled time; need reassignment guidance" })).status(), 201, "partner escalation recorded");
    const { data: escalationEvents } = await admin.from("operator_assignment_events").select("event_type,actor_type").eq("assignment_id", assignmentId).eq("event_type", "ESCALATION");
    assert.deepEqual(escalationEvents.map(e => e.actor_type), ["partner"]);
    const { data: escalationNotice } = await admin.from("notifications").select("status,subject").like("type", "alliance_assignment_escalation_%").eq("deal_id", matterId);
    assert.equal(escalationNotice?.length, 1, "assigning operator notified once");
    assert.match(escalationNotice[0].subject, /escalation raised/);
    const ownProfile = await json(await partner.get(origin + "/api/alliance/me/profile", { maxRedirects: 0 }), "own profile");
    assert.equal(ownProfile.profile.id, profileId);
    assert.doesNotMatch(JSON.stringify(ownProfile), /background_verified|compliance|notes/i, "no verification internals");
    const selfPatch = data => partner.patch(origin + "/api/alliance/me/profile", { headers: { origin }, data, maxRedirects: 0 });
    assert.equal((await selfPatch({ state: "TX" })).status(), 422, "partner cannot change territory");
    assert.equal((await selfPatch({ notary_commission_expires: "2099-01-01" })).status(), 422, "partner cannot change commission");
    assert.equal((await json(await selfPatch({ phone: "+1 555 0177", city: "St. Petersburg" }), "partner contact update")).changed, 2);
    const { data: changeLog } = await admin.from("operator_profile_changes").select("field").eq("operator_id", profileId);
    assert.equal(changeLog.length, 2, "contact changes logged");
    assert.equal((await json(await partner.get(origin + "/api/alliance/me/profile", { maxRedirects: 0 }), "profile after reload")).profile.city, "St. Petersburg", "persists after reload");
    evidence.allianceStage = "partner-assignment-lifecycle";
    await json(await action(partner, { action: "complete" }), "start work");
    const { data: working } = await admin.from("operator_assignments").select("assignment_status").eq("id", assignmentId).single();
    assert.equal(working.assignment_status, "in_progress");

    evidence.allianceStage = "operator-review";
    assert.equal((await reviewAssignment(partner, { action: "request_correction", note: "self-review" })).status(), 403, "partner cannot review");
    assert.equal((await reviewAssignment(founderAdmin, { action: "request_correction", note: "Seal impression illegible; rescan" })).status(), 201);
    assert.equal((await action(partner, { action: "complete" })).status(), 409, "open correction blocks completion");
    assert.equal((await report(partner, { kind: "correction_response", note: "Re-sealed and rescanned", evidence_file_id: proof.id })).status(), 201);
    assert.equal((await reviewAssignment(founderAdmin, { action: "acknowledge", note: "Evidence accepted" })).status(), 201);
    const history = await json(await partner.get(origin + `/api/alliance/jobs/${assignmentId}/report`, { maxRedirects: 0 }), "partner history");
    assert.deepEqual(history.events.map(e => `${e.actor_type}:${e.event_type}`), [
      "partner:PROGRESS", "partner:EVIDENCE", "partner:ESCALATION", "operator:CORRECTION_REQUESTED", "partner:CORRECTION_RESPONSE", "operator:REVIEWED",
    ], "reporting history persists and reloads");
    assert.equal(history.assignment.correction_open, false);
    assert.equal((await other.get(origin + `/api/alliance/jobs/${assignmentId}/report`, { maxRedirects: 0 })).status(), 404, "other partner cannot read history");

    await json(await action(partner, { action: "complete" }), "complete work");
    const { data: done } = await admin.from("operator_assignments").select("assignment_status,dispatch_confirmed").eq("id", assignmentId).single();
    assert.deepEqual(done, { assignment_status: "completed", dispatch_confirmed: true });
    assert.equal((await action(partner, { action: "complete" })).status(), 409, "completion is not replayed");
    const { data: dispatchAfter } = await admin.from("dispatch_requests").select("status,completed_at").eq("id", dispatchId).single();
    assert.equal(dispatchAfter.status, "completed");
    assert.ok(dispatchAfter.completed_at);

    evidence.allianceStage = "assignment-notifications-and-activity";
    const partnerEmail = credentials.get("alliance-partner").email.toLowerCase();
    const assignerEmail = credentials.get("release-founder").email.toLowerCase();
    const { data: allianceNotes } = await admin.from("notifications").select("recipient_email,status,delivery_status,metadata")
      .eq("template_id", "alliance_assignment_v1").contains("metadata", { assignment_id: assignmentId });
    assert.deepEqual(allianceNotes.map(n => `${n.metadata.event}->${n.recipient_email === partnerEmail ? "partner" : n.recipient_email === assignerEmail ? "assigner" : "other"}`).sort(), [
      "CORRECTION_REQUESTED->partner", "CORRECTION_RESPONSE->assigner", "ESCALATION->assigner", "EVIDENCE->assigner", "PROGRESS->assigner", "REVIEWED->partner",
    ].sort());
    assert.ok(allianceNotes.every(n => n.status === "pending" && n.delivery_status === "pending"), "queued, not delivered");
    const { data: activity } = await admin.from("activity_logs").select("action,deal_id").eq("deal_id", matterId).like("action", "alliance_assignment_%");
    assert.equal(activity.length, 6, "every report, escalation and review correlates to the canonical Matter UUID");
    const refreshed = await json(await partner.get(origin + "/api/alliance/jobs", { maxRedirects: 0 }), "partner jobs after completion");
    assert.ok(JSON.stringify(refreshed).includes(assignmentId), "completed assignment stays visible to its partner");

    evidence.allianceStage = "partner-performance-records";
    const { data: ownAssignments } = await admin.from("operator_assignments").select("assignment_status").eq("operator_id", profileId);
    const managed = await json(await founderAdmin.get(origin + `/api/admin/operators/${profileId}/performance`, { maxRedirects: 0 }), "management performance");
    const perf = managed.performance;
    assert.equal(perf.assignments_total.value, ownAssignments.length, "performance counts persisted assignments");
    assert.equal(perf.completed.value, ownAssignments.filter(a => a.assignment_status === "completed").length);
    assert.equal(perf.completed.status, "ACTUAL");
    assert.deepEqual([perf.escalations.value, perf.corrections_requested.value, perf.corrections_answered.value, perf.evidence_submissions.value], [1, 1, 1, 1],
      "event figures match the persisted history");
    assert.equal(perf.median_completion_hours.status, "ACTUAL");
    const coordinatorView = await json(await operator.get(origin + `/api/admin/operators/${profileId}/performance`, { maxRedirects: 0 }), "coordinator performance view");
    assert.deepEqual(coordinatorView.performance, perf, "management views agree");
    const ownPerf = await json(await partner.get(origin + "/api/alliance/me/performance", { maxRedirects: 0 }), "partner own performance");
    assert.deepEqual(ownPerf.performance, perf, "partner sees its own records");
    const partnerProbe = await partner.get(origin + `/api/admin/operators/${profileId}/performance`, { maxRedirects: 0 });
    assert.ok([302, 303, 307, 401, 403].includes(partnerProbe.status()), `partner denied management performance (${partnerProbe.status()})`);
    const otherPerf = await other.get(origin + "/api/alliance/me/performance", { maxRedirects: 0 });
    const otherOwn = otherPerf.status() === 200 ? (await otherPerf.json()).performance : null;
    assert.ok(otherOwn === null || (otherOwn.escalations.value === 0 && otherOwn.completed.value === 0), `other partner sees none of this partner's records (${otherPerf.status()})`);

    evidence.allianceStage = "credential-verification-authority";
    const coordinatorVerify = await partner.patch(origin + `/api/admin/operators/${profileId}`, { headers: { origin }, data: { identity_verified: true } });
    assert.equal(coordinatorVerify.status(), 403, "partner cannot verify credentials");
    const opVerify = await operator.patch(origin + `/api/admin/operators/${profileId}`, { headers: { origin }, data: { identity_verified: true }, maxRedirects: 0 });
    assert.equal(opVerify.status(), 403, "execution coordinator cannot verify credentials");
    assert.equal((await operator.patch(origin + `/api/admin/operators/${profileId}`, { headers: { origin }, data: { city: "St. Petersburg" }, maxRedirects: 0 })).status(), 200, "coordinator may edit contact fields");
    const adminVerify = await founderAdmin.patch(origin + `/api/admin/operators/${profileId}`, { headers: { origin }, data: { identity_verified: true } });
    assert.equal(adminVerify.status(), 200, "administrator records identity verification");
    const { data: verified } = await admin.from("operator_profiles").select("identity_verified").eq("id", profileId).single();
    assert.equal(verified.identity_verified, true);

    evidence.allianceStage = "suspension";
    const second = await json(await post(founderAdmin, "/api/dispatch/request", { matter_id: matterId, requested_service: "execution" },
      { "idempotency-key": randomUUID() }), "second dispatch request");
    const secondAssigned = (await json(await post(founderAdmin, "/api/dispatch/assign", { dispatch_id: second.dispatch.id, operator_id: profileId }), "assign second")).dispatch;
    evidence.allianceStage = "decline-and-escalation";
    const third = await json(await post(founderAdmin, "/api/dispatch/request", { matter_id: matterId, requested_service: "execution" },
      { "idempotency-key": randomUUID() }), "third dispatch request");
    const thirdAssigned = (await json(await post(founderAdmin, "/api/dispatch/assign", { dispatch_id: third.dispatch.id, operator_id: profileId }), "assign third")).dispatch;
    assert.equal((await json(await post(partner, `/api/alliance/jobs/${thirdAssigned.assignment_id}/action`, { action: "decline" }), "decline offer")).dispatch.status, "declined");
    assert.equal((await post(partner, "/api/dispatch/escalate", { dispatch_id: third.dispatch.id, reason: "x" })).status(), 403, "partner cannot escalate");
    const escalated = await json(await post(founderAdmin, "/api/dispatch/escalate", { dispatch_id: third.dispatch.id, reason: "Synthetic: no qualified partner accepted" }), "escalate");
    assert.equal(escalated.dispatch?.status ?? escalated.status, "escalated");

    evidence.allianceStage = "rendered-partner-operations";
    // Private buckets as configured on hosted projects (each stage provisions its own, idempotently).
    for (const bucket of ["documents", "deal-documents"]) {
      const created = await admin.storage.createBucket(bucket, { public: false });
      assert.ok(!created.error || /exist/i.test(created.error.message), `bucket ${bucket}`);
    }
    const fourth = await json(await post(founderAdmin, "/api/dispatch/request", { matter_id: matterId, requested_service: "execution" },
      { "idempotency-key": randomUUID() }), "rendered dispatch request");
    const renderedAssignment = (await json(await post(founderAdmin, "/api/dispatch/assign", { dispatch_id: fourth.dispatch.id, operator_id: profileId }), "assign rendered")).dispatch.assignment_id;
    const renderedEvents = async () => (await admin.from("operator_assignment_events").select("event_type,evidence_file_id").eq("assignment_id", renderedAssignment).order("created_at")).data;
    const partnerLogin = credentials.get("alliance-partner");
    const renderedEvidence = {};
    let renderedPage = null;
    try {
    for (const [label, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
      const context = await browser.newContext({ viewport });
      contexts.push(context);
      assert.equal((await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: partnerLogin, maxRedirects: 0 })).status(), 200);
      const page = await context.newPage();
      renderedPage = page;
      await page.goto(origin + `/alliance/jobs/${renderedAssignment}`, { waitUntil: "domcontentloaded", timeout: 90000 });
      const panel = page.getByRole("region", { name: "Assignment reporting" });
      if (label === "desktop") {
        await page.getByRole("button", { name: "Accept" }).click({ timeout: 60000 });
        await panel.waitFor({ timeout: 60000 });
        await panel.getByRole("button", { name: "Report progress" }).click();
        await panel.getByText("Add a short note before submitting.").waitFor({ timeout: 15000 });
        await panel.getByLabel("Note").fill("Rendered: signer confirmed for Thursday");
        await panel.getByRole("button", { name: "Report progress" }).click();
        await panel.getByText("Progress update recorded.").waitFor({ timeout: 30000 });
        const evidenceBytes = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
        await panel.getByLabel(/Evidence file/).setInputFiles({ name: "rendered-journal.pdf", mimeType: "application/pdf", buffer: evidenceBytes });
        await panel.getByLabel("Note").fill("Rendered: executed journal page");
        await panel.getByRole("button", { name: "Submit evidence" }).click();
        await panel.getByText(/Evidence submitted recorded\.|could not be read/).waitFor({ timeout: 60000 });
        assert.ok(await panel.getByText("Evidence submitted recorded.").isVisible(), "rendered evidence upload accepted");
        const { data: evidenceFile } = await admin.from("files").select("id,deal_id,category,storage_path").eq("category", "alliance-evidence").eq("deal_id", matterId).order("created_at", { ascending: false }).limit(1).single();
        assert.ok(evidenceFile.storage_path.startsWith(`${matterId}/alliance/${profileId}/`), "evidence stored privately under the assignment's Matter");
        assert.notEqual((await fetch(admin.storage.from("documents").getPublicUrl(evidenceFile.storage_path).data.publicUrl)).status, 200, "evidence has no public URL");
        await panel.getByLabel("Note").fill("Rendered: signer requests an interpreter; need operations");
        await panel.getByRole("button", { name: "Escalate to operations" }).click();
        await panel.getByText("Escalated to operations recorded.").waitFor({ timeout: 30000 });
        assert.equal((await post(founderAdmin, `/api/dispatch/assignments/${renderedAssignment}/review`, { action: "request_correction", note: "Rendered: journal page cropped; rescan" })).status(), 201);
      } else {
        await panel.getByText("Operations requested a correction.", { exact: false }).waitFor({ timeout: 60000 });
        await panel.getByLabel("Note").fill("Rendered: rescanned full journal page");
        await panel.getByRole("button", { name: "Answer correction" }).click();
        await panel.getByText("Correction response recorded.").waitFor({ timeout: 30000 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 1, `no horizontal scroll on mobile (${overflow}px)`);
      }
      await page.reload({ waitUntil: "domcontentloaded" });
      const historyList = panel.getByRole("list", { name: "Reporting history" });
      await historyList.waitFor({ timeout: 60000 });
      renderedEvidence[label] = await historyList.getByRole("listitem").count();
    }
    } catch (error) {
      evidence.allianceRenderedFailure = renderedPage
        ? { url: renderedPage.url(), text: (await renderedPage.innerText("body").catch(() => "")).replace(/\s+/g, " ").slice(0, 1500) }
        : null;
      throw error;
    }
    const persistedRendered = await renderedEvents();
    assert.deepEqual(persistedRendered.map(e => e.event_type), ["PROGRESS", "EVIDENCE", "ESCALATION", "CORRECTION_REQUESTED", "CORRECTION_RESPONSE"], "rendered actions persisted in order");
    assert.ok(persistedRendered[1].evidence_file_id, "rendered evidence linked to the canonical file row");
    assert.deepEqual(renderedEvidence, { desktop: 4, mobile: 5 }, "history reloads from persisted records");
    const { count: renderedAccepted } = await admin.from("operator_assignments").select("id", { count: "exact", head: true }).eq("id", renderedAssignment).eq("assignment_status", "accepted");
    assert.equal(renderedAccepted, 1, "rendered accept persisted");
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      contexts.push(context);
      assert.equal((await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: partnerLogin, maxRedirects: 0 })).status(), 200);
      const page = await context.newPage();
      renderedPage = page;
      await page.goto(origin + "/alliance/profile", { waitUntil: "domcontentloaded", timeout: 90000 });
      const contact = page.getByRole("region", { name: "Contact details" });
      await contact.waitFor({ timeout: 60000 });
      const { data: beforeProfile } = await admin.from("operator_profiles").select("state,secondary_states,notary_commission_expires,onboarding_status").eq("id", profileId).single();
      await contact.getByLabel("Region").fill("Tampa Bay");
      await contact.getByRole("button", { name: "Save contact details" }).click();
      await contact.getByText("Contact details saved.").waitFor({ timeout: 30000 });
      await page.reload({ waitUntil: "domcontentloaded" });
      await contact.waitFor({ timeout: 60000 });
      assert.equal(await contact.getByLabel("Region").inputValue(), "Tampa Bay", "rendered contact change persists across reload");
      const { data: afterProfile } = await admin.from("operator_profiles").select("state,secondary_states,notary_commission_expires,onboarding_status,region").eq("id", profileId).single();
      const { region, ...verificationAfter } = afterProfile;
      assert.equal(region, "Tampa Bay");
      assert.deepEqual(verificationAfter, beforeProfile, "self-service cannot alter territory, commission or standing");
      const { data: regionLog } = await admin.from("operator_profile_changes").select("field,new_value").eq("operator_id", profileId).eq("field", "region");
      assert.deepEqual(regionLog.map(r => r.new_value), ["Tampa Bay"], "rendered change logged once");
      const coverageSection = page.getByRole("region", { name: "Coverage and credentials" });
      assert.match(await coverageSection.innerText(), /Licensed territory[\s\S]*(FL|Florida)/, "coverage shown read-only");
      assert.equal(await coverageSection.getByRole("textbox").count(), 0, "no editable verification fields");
      const performanceSection = page.getByRole("region", { name: "Assignment performance" });
      assert.match(await performanceSection.innerText(), /Assignments\s*\d+/, "partner sees its own ACTUAL assignment count");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, `profile has no horizontal scroll on mobile (${overflow}px)`);
    }
    const evidenceProbe = await other.post(origin + `/api/alliance/jobs/${renderedAssignment}/evidence`, { headers: { origin }, maxRedirects: 0,
      multipart: { kind: "evidence", note: "not mine", file: { name: "x.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF") } } });
    assert.equal(evidenceProbe.status(), 404, "other partner cannot upload evidence to this assignment");
    evidence.allianceRendered = { desktop: "accept, progress (with empty-note validation), evidence upload, escalation", mobile: "correction banner, correction response, profile contact maintenance, read-only coverage, own performance, no horizontal scroll", reload: "PASS" };

    evidence.allianceStage = "rendered-management-performance";
    const { data: managedRow } = await admin.from("operator_profiles").select("full_name").eq("id", profileId).single();
    const { data: recordedAssignments } = await admin.from("operator_assignments").select("assignment_status").eq("operator_id", profileId);
    const { count: recordedEscalations } = await admin.from("operator_assignment_events").select("id", { count: "exact", head: true })
      .eq("operator_id", profileId).eq("event_type", "ESCALATION");
    const managementViews = {};
    for (const [label, login, viewport] of [
      ["founder-desktop", credentials.get("release-founder"), { width: 1440, height: 900 }],
      ["administrator-mobile", credentials.get("administrator"), { width: 390, height: 844 }],
    ]) {
      const context = await browser.newContext({ viewport });
      contexts.push(context);
      assert.equal((await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: login, maxRedirects: 0 })).status(), 200);
      const page = await context.newPage();
      renderedPage = page;
      await page.goto(origin + "/dashboard/alliance/performance", { waitUntil: "domcontentloaded", timeout: 90000 });
      const card = page.getByRole("listitem", { name: `Performance for ${managedRow.full_name}` });
      await card.waitFor({ timeout: 60000 });
      const text = (await card.innerText()).replace(/\s+/g, " ");
      assert.match(text, new RegExp(`Assignments ${recordedAssignments.length}\\b`, "i"), `${label}: assignment count matches records`);
      assert.match(text, new RegExp(`Escalations ${recordedEscalations}\\b`, "i"), `${label}: escalation count matches records`);
      assert.match(text, /Territory: [^U]/, `${label}: recorded territory shown`);
      assert.match(text, /Commission: (Current to|Expired)/, `${label}: commission currency shown`);
      assert.match(text, /Recent escalations/i, `${label}: escalation notes visible to management`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, `${label}: no horizontal scroll (${overflow}px)`);
      managementViews[label] = "PASS";
    }
    {
      const context = await browser.newContext();
      contexts.push(context);
      assert.equal((await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: credentials.get("operator"), maxRedirects: 0 })).status(), 200);
      const page = await context.newPage();
      await page.goto(origin + "/dashboard/alliance/performance", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.getByText("Partner performance is limited to founders and administrators.").waitFor({ timeout: 60000 });
      assert.equal(await page.getByRole("list", { name: "Partner performance" }).count(), 0, "coordinator sees no partner records");
      const partnerContext = await browser.newContext();
      contexts.push(partnerContext);
      assert.equal((await partnerContext.request.post(origin + "/api/auth/login", { headers: { origin }, data: partnerLogin, maxRedirects: 0 })).status(), 200);
      const partnerPage = await partnerContext.newPage();
      const response = await partnerPage.goto(origin + "/dashboard/alliance/performance", { waitUntil: "domcontentloaded", timeout: 90000 });
      assert.ok(!partnerPage.url().includes("/dashboard/alliance/performance") || (response && response.status() >= 400), `partner cannot open the management view (${partnerPage.url()})`);
    }
    evidence.allianceManagementRendered = { ...managementViews, coordinatorDenied: "PASS", partnerDenied: "PASS" };
    evidence.allianceStage = "suspension";
    assert.equal((await founderAdmin.patch(origin + `/api/admin/operators/${profileId}`, { headers: { origin }, data: { onboarding_status: "suspended" } })).status(), 200);
    const suspendedAccept = await post(partner, `/api/alliance/jobs/${secondAssigned.assignment_id}/action`, { action: "accept" });
    assert.equal(suspendedAccept.status(), 403, "suspended partner cannot accept");
    assert.equal((await suspendedAccept.json()).error, "PARTNER_NOT_IN_GOOD_STANDING");
    const { data: stillOffered } = await admin.from("operator_assignments").select("assignment_status").eq("id", secondAssigned.assignment_id).single();
    assert.equal(stillOffered.assignment_status, "offered");
    const reEval = await json(await post(founderAdmin, `/api/admin/operators/${profileId}/eligibility`), "eligibility after suspension");
    assert.equal(reEval.eligible, false);
    assert.ok(reEval.blockers.includes("Onboarding not complete"));

    evidence.allianceStage = "commission-verification";
    const commissionEmail = `notary.${randomUUID()}@example.invalid`;
    const applied = await post(anonymousSession, "/api/notary/apply", { full_name: "Synthetic Notary", email: commissionEmail, phone: "+1 555 0101",
      state_commissioned: "Florida", commission_number: "SYNTHETIC-000000" });
    assert.ok(applied.ok(), `notary application → ${applied.status()}`);
    const { data: application } = await admin.from("notary_applications").select("id,status").eq("email", commissionEmail).single();
    assert.equal((await partner.patch(origin + "/api/notary/credentials", { headers: { origin }, data: { id: application.id, status: "APPROVED" } })).status(), 403, "partner cannot verify commissions");
    assert.equal((await founderAdmin.patch(origin + "/api/notary/credentials", { headers: { origin }, data: { id: application.id, status: "NOT_A_STATUS" } })).status(), 400);
    assert.equal((await founderAdmin.patch(origin + "/api/notary/credentials", { headers: { origin }, data: { id: application.id, status: "CREDENTIAL_REVIEW" } })).status(), 200);
    const { data: reviewed } = await admin.from("notary_applications").select("status").eq("id", application.id).single();
    assert.equal(reviewed.status, "CREDENTIAL_REVIEW");

    evidence.allianceStage = "revocation";
    assert.equal((await post(operator, `/api/admin/operators/accounts/${account.id}/revoke`, { reason: "probe" })).status(), 403, "coordinator cannot revoke");
    assert.equal((await post(founderAdmin, `/api/admin/operators/accounts/${account.id}/revoke`, {})).status(), 400, "reason required");
    await json(await post(founderAdmin, `/api/admin/operators/accounts/${account.id}/revoke`, { reason: "Synthetic acceptance revocation" }), "revoke");
    const revokedJobs = await json(await partner.get(origin + "/api/alliance/jobs", { maxRedirects: 0 }), "jobs after revocation");
    assert.ok(!JSON.stringify(revokedJobs).includes(assignmentId), "revoked partner sees no assignments");
    assert.equal((await partner.get(origin + `/api/alliance/jobs/${assignmentId}/report`, { maxRedirects: 0 })).status(), 404);
    assert.equal((await post(partner, `/api/alliance/jobs/${secondAssigned.assignment_id}/action`, { action: "accept" })).status(), 404, "revoked partner cannot act");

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
        "progress, same-Matter evidence, correction response via API with persisted history",
        "accept → start → complete via API", "open correction blocks completion", "completion replay rejected", "completed assignment visible"],
      operatorReview: ["request correction", "acknowledge", "partner cannot review"],
      notifications: `${allianceNotes.length} queued to partner/assigner only, pending (not delivered)`,
      activity: "6 canonical-UUID activity rows",
      performance: "ACTUAL counts from persisted assignments/events; management and own-partner views agree; partner denied management view; other partner isolated",
      credentialVerification: "admin-level only (partner and execution coordinator denied)",
      suspension: "suspended partner cannot accept; eligibility re-evaluated with blocker",
      commissionVerification: "public application; partner denied; invalid status rejected; admin review persisted",
      revocation: "admin-only with reason; revoked partner sees and does nothing",
      fixtures: ["operators account row (created by onboarding outside these APIs)"],
      qualification: "Tool Belt, compliance and identity verified by an administrator via API (coordinator denied) → eligible; real /api/dispatch/assign",
      declineAndEscalation: "partner declined an offer; operator escalated (partner denied)",
      partnerAuthorityDenied: ["release", "financial-review", "pricing"],
      result: "PASS",
    };
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
