// VA workspace operational acceptance against the disposable stack: real Auth,
// real API routes, the canonical va_tasks ledger and va_task_transition RPC.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function exerciseVaTaskLifecycle({ browser, origin, admin, matterId, credentials, accountIds, evidence }) {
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

    evidence.vaTaskStage = "disabled-account";
    const second = await post(founderAdmin, "/api/dashboard/va/tasks/assign", { ...assignBody, task_type: "client_follow_up" });
    assert.equal(second.status(), 200);
    const secondId = (await second.json()).task_id;
    const disabled = await admin.auth.admin.updateUserById(vaId, { app_metadata: { role: "virtual_assistant", disabled: true } });
    assert.equal(disabled.error, null);
    const afterDisable = (await post(va, `/api/va/tasks/${secondId}/complete`)).status();
    assert.ok([401, 403].includes(afterDisable), `disabled VA session must be denied (got ${afterDisable})`);
    assert.equal((await task(secondId)).status, "pending", "disabled account changed nothing");

    evidence.vaTaskLifecycle = {
      assignment: "founder_admin only (client and VA denied)", assignedAccess: true,
      unassignedVaDenied: true, clientDenied: true, unknownTaskNotFound: true,
      transitions: ["pending", "escalated", "completed"], replayConflict: true,
      auditAttribution: true, vaFinancialMutationDenied: true, disabledAccountDenied: true,
      result: "PASS",
    };
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
