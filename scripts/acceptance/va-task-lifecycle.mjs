// VA workspace operational acceptance against the disposable stack: real Auth,
// real API routes, the canonical va_tasks ledger and va_task_transition RPC.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function exerciseVaTaskLifecycle({ browser, origin, admin, matterId, credentials, accountIds, evidence, users, cronSecret }) {
  const contexts = [];
  const login = async label => {
    const context = await browser.newContext();
    contexts.push(context);
    const response = await context.request.post(origin + "/api/auth/login", {
      headers: { origin }, data: credentials.get(label), maxRedirects: 0,
    });
    assert.equal(response.status(), 200, `sign-in ${label}`);
    return context.request;
  };
  const post = (session, path, data = {}) => session.post(origin + path, { headers: { origin }, data, maxRedirects: 0 });
  const task = async id => {
    const { data, error } = await admin.from("va_tasks").select("status,assigned_to,matter_id,completed_at,escalated_at").eq("id", id).single();
    assert.equal(error, null);
    return data;
  };
  const events = async id => {
    const { data, error } = await admin.from("va_task_events").select("event_type,actor_id").eq("task_id", id).order("created_at");
    assert.equal(error, null);
    return data.map(row => row.event_type);
  };

  try {
    const founderAdmin = await login("release-founder");
    const va = await login("virtual-assistant");
    const vaManager = await login("va-management");
    const client = await login("client");
    const vaId = accountIds.get("virtual-assistant");
    assert.ok(vaId);

    evidence.vaTaskStage = "assignment";
    const assignBody = { assigned_to: vaId, matter_id: matterId, task_type: "verify_upload", urgency: "high",
      notes_public: "Synthetic acceptance task", next_action: "Verify the synthetic upload" };
    assert.equal((await post(client, "/api/dashboard/va/tasks/assign", assignBody)).status(), 403, "client cannot assign");
    assert.equal((await post(va, "/api/dashboard/va/tasks/assign", assignBody)).status(), 403, "VA cannot assign");
    const assigned = await post(founderAdmin, "/api/dashboard/va/tasks/assign", assignBody);
    assert.equal(assigned.status(), 200);
    const taskId = (await assigned.json()).task_id;
    assert.deepEqual(await task(taskId), { status: "pending", assigned_to: vaId, matter_id: matterId, completed_at: null, escalated_at: null });
    assert.deepEqual(await events(taskId), ["VA_TASK_CREATED", "VA_TASK_ASSIGNED"]);

    evidence.vaTaskStage = "assigned-access";
    const listed = await va.get(origin + "/api/va/tasks", { maxRedirects: 0 });
    assert.equal(listed.status(), 200);
    assert.ok(JSON.stringify(await listed.json()).includes(taskId), "assigned VA sees the persisted task");

    evidence.vaTaskStage = "denials";
    assert.equal((await post(vaManager, `/api/va/tasks/${taskId}/complete`)).status(), 403, "unassigned VA cannot complete");
    assert.equal((await post(client, `/api/va/tasks/${taskId}/complete`)).status(), 403, "client cannot complete");
    assert.equal((await post(va, `/api/va/tasks/${randomUUID()}/complete`)).status(), 404, "unknown task");
    assert.equal((await task(taskId)).status, "pending", "denied actions change nothing");

    evidence.vaTaskStage = "escalate-and-complete";
    assert.equal((await post(va, `/api/va/tasks/${taskId}/escalate`, { reason: "Synthetic: document illegible" })).status(), 200);
    assert.equal((await task(taskId)).status, "escalated");
    assert.equal((await post(va, `/api/va/tasks/${taskId}/escalate`, { reason: "again" })).status(), 409, "cannot re-escalate");
    assert.equal((await post(va, `/api/va/tasks/${taskId}/complete`)).status(), 200);
    const completed = await task(taskId);
    assert.equal(completed.status, "completed");
    assert.ok(completed.completed_at && completed.escalated_at);
    assert.equal((await post(va, `/api/va/tasks/${taskId}/complete`)).status(), 409, "completion is not replayed");
    assert.deepEqual(await events(taskId), ["VA_TASK_CREATED", "VA_TASK_ASSIGNED", "VA_TASK_ESCALATED", "VA_TASK_COMPLETED"]);
    const { data: attributed } = await admin.from("va_task_events").select("actor_id").eq("task_id", taskId)
      .in("event_type", ["VA_TASK_ESCALATED", "VA_TASK_COMPLETED"]);
    assert.ok(attributed.every(row => row.actor_id === vaId), "transitions are attributed to the VA");

    evidence.vaTaskStage = "financial-denial";
    for (const [path, body] of [
      ["/api/admin/wise/reconciliation-exceptions", { action: "review_final_balance", eventId: randomUUID(), disposition: "reviewed", notes: "x" }],
      [`/api/deals/${matterId}/apply-discount`, { code: "SYNTHETIC" }],
    ]) {
      const denied = (await post(va, path, body)).status();
      assert.ok([401, 403].includes(denied), `VA financial mutation denied: ${path} → ${denied}`);
    }

    evidence.vaTaskStage = "supervised-work";
    const vaSecondId = accountIds.get("va-management");
    assert.ok(vaSecondId);
    const workAssigned = await post(founderAdmin, "/api/dashboard/va/tasks/assign", { ...assignBody, task_type: "document_correction_required" });
    assert.equal(workAssigned.status(), 200);
    const workId = (await workAssigned.json()).task_id;
    const { data: evidenceFile, error: fileError } = await admin.from("files")
      .insert({ deal_id: matterId, filename: "synthetic-va-evidence.pdf", uploaded_by: "acceptance" }).select("id").single();
    assert.equal(fileError, null);
    const work = (session, body) => post(session, `/api/va/tasks/${workId}/work`, body);
    const review = (session, body) => post(session, `/api/va/tasks/${workId}/review`, body);
    assert.equal((await va.post(origin + `/api/va/tasks/${workId}/work`, { headers: { origin: "https://attacker.example" }, data: { action: "accept" } })).status(), 403, "cross-origin work denied");
    assert.equal((await work(vaManager, { action: "accept" })).status(), 403, "unassigned VA cannot accept");

    // Rendered VA workspace: accept, then log progress, through the actual buttons, at 390px.
    const vaContext = contexts[1];
    const vaPage = await vaContext.newPage();
    await vaPage.setViewportSize({ width: 390, height: 844 });
    const opened = await vaPage.goto(origin + "/va/tasks", { waitUntil: "domcontentloaded" });
    assert.equal(opened?.status(), 200);
    const accept = vaPage.getByRole("button", { name: "ACCEPT", exact: true });
    await accept.first().waitFor({ state: "visible", timeout: 90000 });
    const [accepted] = await Promise.all([
      vaPage.waitForResponse(r => r.url().endsWith(`/api/va/tasks/${workId}/work`) && r.request().method() === "POST"),
      accept.first().click(),
    ]);
    assert.equal(accepted.status(), 200);
    await vaPage.getByText("In progress", { exact: true }).first().waitFor({ state: "visible", timeout: 90000 });
    await vaPage.getByRole("textbox", { name: "Work note" }).fill("Synthetic progress: verified page 1");
    const [logged] = await Promise.all([
      vaPage.waitForResponse(r => r.url().endsWith(`/api/va/tasks/${workId}/work`) && r.request().method() === "POST"),
      vaPage.getByRole("button", { name: "LOG PROGRESS", exact: true }).click(),
    ]);
    assert.equal(logged.status(), 200);
    await vaPage.reload({ waitUntil: "domcontentloaded" });
    await vaPage.getByText("In progress", { exact: true }).first().waitFor({ state: "visible", timeout: 90000 });
    const overflow = await vaPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, "VA task queue has no horizontal overflow at 390px");
    await vaPage.close();

    assert.equal((await work(va, { action: "submit_review", note: "Ready", evidence_file_id: randomUUID() })).status(), 400, "unknown evidence rejected");
    assert.equal((await work(va, { action: "submit_review", note: "Ready for review", evidence_file_id: evidenceFile.id })).status(), 200);
    assert.equal((await task(workId)).status, "review");
    assert.equal((await review(va, { action: "approve" })).status(), 403, "VA cannot approve own work");
    assert.equal((await review(client, { action: "approve" })).status(), 403, "client cannot review");
    assert.equal((await review(vaManager, { action: "request_correction", note: "" })).status(), 400, "correction needs a note");
    assert.equal((await review(vaManager, { action: "request_correction", note: "Synthetic: re-check page 2" })).status(), 200);
    assert.equal((await task(workId)).status, "in_progress");
    assert.equal((await work(va, { action: "submit_review", note: "Corrected page 2" })).status(), 200);
    assert.equal((await review(vaManager, { action: "approve", note: "Approved" })).status(), 200);
    assert.equal((await task(workId)).status, "completed");
    assert.equal((await review(vaManager, { action: "approve" })).status(), 409, "approval is not replayed");
    const workEvents = await events(workId);
    for (const type of ["VA_TASK_ACCEPTED", "VA_TASK_PROGRESS", "VA_TASK_SUBMITTED_FOR_REVIEW", "VA_TASK_CORRECTION_REQUESTED", "VA_TASK_REVIEW_APPROVED"]) {
      assert.ok(workEvents.includes(type), type);
    }

    evidence.vaTaskStage = "notifications";
    const workNotes = async () => {
      const { data, error } = await admin.from("notifications")
        .select("recipient_email,status,delivery_status,error_classification,delivery_attempts,provider_message_id,metadata,idempotency_key")
        .eq("template_id", "va_task_lifecycle_v1").contains("metadata", { va_task_id: workId });
      assert.equal(error, null);
      return data;
    };
    const queued = await workNotes();
    const vaEmail = credentials.get("virtual-assistant").email.toLowerCase();
    const leadEmail = credentials.get("release-founder").email.toLowerCase();
    const route = queued.map(n => `${n.metadata.event}->${n.recipient_email === vaEmail ? "va" : n.recipient_email === leadEmail ? "assigner" : "other"}`).sort();
    assert.deepEqual(route, [
      "VA_TASK_ACCEPTED->assigner", "VA_TASK_ASSIGNED->va", "VA_TASK_CORRECTION_REQUESTED->va", "VA_TASK_PROGRESS->assigner",
      "VA_TASK_REVIEW_APPROVED->va", "VA_TASK_SUBMITTED_FOR_REVIEW->assigner", "VA_TASK_SUBMITTED_FOR_REVIEW->assigner",
    ].sort(), "each transition notified exactly its authorized internal recipient (supervisor actions notify the VA)");
    assert.ok(queued.every(n => n.status === "pending" && n.delivery_status === "pending"), "queued, not sent");
    assert.equal(new Set(queued.map(n => n.idempotency_key)).size, queued.length, "no duplicate notifications (approval replay added none)");
    const reconciled = await founderAdmin.get(origin + "/api/cron/notification-reconcile", { headers: { authorization: `Bearer ${cronSecret}` }, maxRedirects: 0 });
    assert.equal(reconciled.status(), 200, "reconcile cron ran");
    const dispatched = await workNotes();
    assert.ok(dispatched.every(n => n.delivery_attempts === 1 && n.status === "sent" && n.provider_message_id && n.delivery_status === "provider_accepted"),
      "dispatcher re-authorized and sent every row once to the synthetic provider; acceptance recorded, delivery not claimed");
    assert.equal((await founderAdmin.get(origin + "/api/cron/notification-reconcile", { headers: { authorization: "Bearer wrong" }, maxRedirects: 0 })).status(), 401, "cron requires its secret");
    evidence.vaNotifications = {
      queuedAtomically: queued.length, recipients: "assignee/assigner only, no self, no client",
      dedupe: true, dispatch: "sent once each to the loopback synthetic provider; provider acceptance recorded, delivery unproven",
      delivered: 0, providerContacted: "loopback synthetic provider only",
    };

    evidence.vaTaskStage = "reassignment";
    const moveAssigned = await post(founderAdmin, "/api/dashboard/va/tasks/assign", { ...assignBody, task_type: "courier_confirmation" });
    const moveId = (await moveAssigned.json()).task_id;
    assert.equal((await post(founderAdmin, `/api/va/tasks/${moveId}/review`, { action: "reassign", note: "rebalance", assigned_to: accountIds.get("client") })).status(), 400, "cannot reassign to a non-VA");
    const otherVa = await admin.auth.admin.createUser({ email: `va-second.${randomUUID()}@example.invalid`, password: randomUUID(), email_confirm: true, app_metadata: { role: "virtual_assistant" } });
    assert.ok(otherVa.data.user?.id);
    users.push(otherVa.data.user.id);
    accountIds.set("va-second", otherVa.data.user.id);
    assert.equal((await post(founderAdmin, `/api/va/tasks/${moveId}/review`, { action: "reassign", note: "Synthetic workload rebalance", assigned_to: otherVa.data.user.id })).status(), 200);
    assert.equal((await task(moveId)).assigned_to, otherVa.data.user.id);
    assert.equal((await post(va, `/api/va/tasks/${moveId}/work`, { action: "accept" })).status(), 403, "previous assignee lost access");

    evidence.vaTaskStage = "supervision-report";
    const ownReportResponse = await va.get(origin + "/api/va/tasks", { maxRedirects: 0 });
    assert.equal(ownReportResponse.status(), 200);
    const ownReport = await ownReportResponse.json();
    assert.ok(!ownReport.tasks.some(row => row.id === taskId || row.id === workId || row.id === moveId), "closed or reassigned tasks excluded");
    const todayStart = new Date(ownReport.completion_date_utc + "T00:00:00.000Z");
    const todayEnd = new Date(todayStart);
    todayEnd.setUTCDate(todayEnd.getUTCDate() + 1);
    const ownCompletion = await admin.from("va_tasks").select("id", { count: "exact", head: true })
      .eq("assigned_to", vaId).eq("status", "completed")
      .gte("completed_at", todayStart.toISOString()).lt("completed_at", todayEnd.toISOString());
    assert.equal(ownCompletion.error, null);
    assert.equal(ownReport.completed_today, ownCompletion.count, "daily count agrees with ledger");
    assert.equal((await va.get(origin + "/api/va/tasks?scope=supervision", { maxRedirects: 0 })).status(), 403, "VA cannot see global aggregates");
    assert.ok([401, 403].includes((await client.get(origin + "/api/va/tasks?scope=supervision", { maxRedirects: 0 })).status()), "client cannot see VA supervision");
    const managerReportResponse = await vaManager.get(origin + "/api/va/tasks?scope=supervision", { maxRedirects: 0 });
    assert.equal(managerReportResponse.status(), 200);
    const managerReport = await managerReportResponse.json();
    assert.equal(managerReport.report.stagnation_hours, 48);
    assert.ok(Number.isInteger(managerReport.report.pending) && managerReport.report.pending >= 1);
    assert.equal(managerReport.tasks, undefined, "supervision returns aggregate counts only");
    evidence.vaSupervisionReport = { ownCompletionMatchesLedger: true, workerDenied: true, clientDenied: true, aggregateOnly: true };

    evidence.vaTaskStage = "va-authority-denial";
    const protectedActions = [
      ["statutory-evidence", `/api/dashboard/ron/sessions/${randomUUID()}/statutory-evidence`, {}],
      ["release", `/api/deals/${matterId}/release`, {}],
      ["matter-close", "/api/admin/close", { deal_id: matterId }],
      ["pricing-override", "/api/admin/founder-pricing-override", { deal_id: matterId }],
      ["wise-settlement", "/api/admin/wise/reconciliation-exceptions", { matterId, paymentReference: "x", providerResourceId: "x", currency: "USD", evidenceLocator: "x", settledAt: new Date().toISOString(), grossAmount: 1, netAmount: 1, feeAmount: 0 }],
      ["financial-clearance-review", "/api/admin/wise/reconciliation-exceptions", { action: "review_final_balance", eventId: randomUUID(), disposition: "reviewed", notes: "x" }],
    ];
    const matterBefore = await admin.from("deals").select("status,is_paid_and_released,payment_confirmed,quote_approved_at").eq("id", matterId).single();
    for (const [family, path, body] of protectedActions) {
      const status = (await post(va, path, body)).status();
      assert.ok([401, 403].includes(status), `VA ${family} denied (got ${status})`);
    }
    const matterAfter = await admin.from("deals").select("status,is_paid_and_released,payment_confirmed,quote_approved_at").eq("id", matterId).single();
    assert.deepEqual(matterAfter.data, matterBefore.data, "VA protected-action attempts changed nothing");
    evidence.vaSupervisedLifecycle = {
      renderedWorkspace: "accept + log progress via /va/tasks buttons at 390px, reload persisted, no overflow",
      transitions: ["pending", "in_progress", "review", "in_progress (correction)", "review", "completed"],
      evidenceScope: "same-Matter file accepted, unknown file rejected",
      separationOfDuties: true, correctionNoteRequired: true, approvalReplayConflict: true,
      reassignment: "to eligible VA only; previous assignee denied",
      authorityDenied: protectedActions.map(action => action[0]),
    };

    evidence.vaTaskStage = "disabled-account";
    const second = await post(founderAdmin, "/api/dashboard/va/tasks/assign", { ...assignBody, task_type: "client_follow_up" });
    assert.equal(second.status(), 200);
    const secondId = (await second.json()).task_id;
    const disabled = await admin.auth.admin.updateUserById(vaId, { app_metadata: { role: "virtual_assistant", disabled: true } });
    assert.equal(disabled.error, null);
    const afterDisable = (await post(va, `/api/va/tasks/${secondId}/complete`)).status();
    assert.ok([401, 403].includes(afterDisable), `disabled VA session must be denied (got ${afterDisable})`);
    assert.equal((await task(secondId)).status, "pending", "disabled account changed nothing");

    evidence.vaTaskStage = "banned-account";
    const reviewTarget = await post(founderAdmin, "/api/dashboard/va/tasks/assign", { ...assignBody, assigned_to: accountIds.get("va-second"), task_type: "schedule_reminder" });
    assert.equal(reviewTarget.status(), 200);
    const bannedTaskId = (await reviewTarget.json()).task_id;
    const banned = await admin.auth.admin.updateUserById(accountIds.get("va-management"), { ban_duration: "87600h" });
    assert.equal(banned.error, null);
    const bannedStatus = (await post(vaManager, `/api/va/tasks/${bannedTaskId}/review`, { action: "reassign", note: "banned probe", assigned_to: vaId })).status();
    assert.ok([401, 403].includes(bannedStatus), `banned VA manager session must be denied (got ${bannedStatus})`);
    assert.equal((await task(bannedTaskId)).assigned_to, accountIds.get("va-second"), "banned account changed nothing");

    evidence.vaTaskLifecycle = {
      assignment: "founder_admin only (client and VA denied)", assignedAccess: true,
      unassignedVaDenied: true, clientDenied: true, unknownTaskNotFound: true,
      transitions: ["pending", "escalated", "completed"], replayConflict: true,
      auditAttribution: true, vaFinancialMutationDenied: true, disabledAccountDenied: true, bannedAccountDenied: true,
      result: "PASS",
    };
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
