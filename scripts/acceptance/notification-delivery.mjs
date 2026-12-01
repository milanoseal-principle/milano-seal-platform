// Notification delivery acceptance through the real dispatcher (cron reconcile) and the real
// Resend webhook, against the loopback synthetic provider. Uses the Alliance assignment
// notifications queued by the alliance-operations stage (synthetic @example.invalid recipients).
// Verifies: provider acceptance only for re-authorized recipients, send-time denial for a revoked
// account, definitive rejection → bounded retry → acceptance, idempotency key passed to the
// provider, signed delivery evidence, duplicate and unsigned events, and terminal immutability.
// The only fixture is advancing one row's next_send_at (standing in for the backoff interval).
import assert from "node:assert/strict";

export async function exerciseNotificationDelivery({ browser, origin, admin, credentials, accountIds, evidence, resend, cronSecret }) {
  const context = await browser.newContext();
  try {
    const request = context.request;
    const cron = () => request.get(origin + "/api/cron/notification-reconcile", { headers: { authorization: `Bearer ${cronSecret}` }, maxRedirects: 0 });
    const rows = async () => {
      const { data, error } = await admin.from("notifications")
        .select("id,recipient_email,status,delivery_status,error_classification,delivery_attempts,provider_message_id,idempotency_key,delivered_at,metadata")
        .eq("template_id", "alliance_assignment_v1").order("created_at");
      assert.equal(error, null);
      return data;
    };
    const partnerEmail = credentials.get("alliance-partner").email.toLowerCase();
    const assignerEmail = credentials.get("release-founder").email.toLowerCase();

    evidence.notificationStage = "queued";
    const queued = await rows();
    const forAssigner = queued.filter(n => n.recipient_email === assignerEmail && n.delivery_attempts === 0);
    const forPartner = queued.filter(n => n.recipient_email === partnerEmail);
    assert.ok(forAssigner.length >= 3, `assigner notifications queued (${forAssigner.length})`);
    assert.ok(forPartner.length >= 2, `partner notifications queued (${forPartner.length})`);

    evidence.notificationStage = "dispatch";
    resend.rejectNextSends(assignerEmail, 1);
    assert.equal((await cron()).status(), 200, "reconcile ran");
    const afterFirst = await rows();
    const byId = new Map(afterFirst.map(n => [n.id, n]));
    const assignerAfter = forAssigner.map(n => byId.get(n.id));
    const rejected = assignerAfter.filter(n => n.status === "failed");
    assert.equal(rejected.length, 1, "exactly one definitive rejection");
    assert.deepEqual([rejected[0].delivery_status, rejected[0].error_classification, rejected[0].delivery_attempts], ["failed", "provider_rejected", 1]);
    const accepted = assignerAfter.filter(n => n.status === "sent");
    assert.equal(accepted.length, assignerAfter.length - 1, "every other re-authorized notification accepted by the provider");
    assert.ok(accepted.every(n => n.provider_message_id && n.delivery_attempts === 1 && n.delivery_status === "provider_accepted"),
      "provider acceptance recorded with its message id; delivery not yet proven");
    const sentById = new Map(resend.state.sent.map(email => [email.id, email]));
    for (const n of accepted) {
      const email = sentById.get(n.provider_message_id);
      assert.ok(email, "the provider holds the recorded message");
      assert.deepEqual(email.to, [assignerEmail]);
      assert.equal(email.idempotencyKey, n.idempotency_key, "provider idempotency key is the row's key");
      assert.ok(email.tags.some(tag => tag.name === "milano_notification" && tag.value === n.id), "message tagged with its notification id");
    }
    const partnerAfter = forPartner.map(n => byId.get(n.id));
    assert.ok(partnerAfter.every(n => n.status !== "sent" && !n.provider_message_id), "revoked partner account is denied at send time");
    assert.ok(!resend.state.sent.some(email => email.to.includes(partnerEmail)), "nothing reached the revoked partner");

    evidence.notificationStage = "professional-send-time";
    // The professional stage ends with the professional account banned: its queued Matter notices
    // must not be sent; once the ban is lifted the same rows go out exactly once.
    let professionalNotices = null;
    if (credentials.has("professional") && accountIds?.has("professional")) {
      const professionalEmail = credentials.get("professional").email.toLowerCase();
      const professionalRows = async () => (await admin.from("notifications")
        .select("id,status,delivery_status,delivery_attempts,provider_message_id,idempotency_key,deal_id,type,recipient_email")
        .eq("template_id", "professional_matter_v1").eq("recipient_email", professionalEmail)).data;
      const queuedForProfessional = await professionalRows();
      assert.ok(queuedForProfessional.length >= 1, `professional Matter notices queued (${queuedForProfessional.length})`);
      assert.ok(queuedForProfessional.every(n => n.idempotency_key === `${n.deal_id}:${n.type}:${n.recipient_email}`), "queued on the canonical key");
      assert.ok(queuedForProfessional.every(n => n.status === "pending" && n.delivery_attempts === 0 && !n.provider_message_id),
        "banned professional's notices were not sent or claimed");
      assert.ok(!resend.state.sent.some(email => email.to.includes(professionalEmail)), "nothing reached the banned professional");
      assert.equal((await admin.auth.admin.updateUserById(accountIds.get("professional"), { ban_duration: "none" })).error, null);
      // The first send after reinstatement is accepted by the provider but its response is lost.
      resend.dropNextResponses(professionalEmail, 1);
      assert.equal((await cron()).status(), 200);
      const released = await professionalRows();
      const uncertain = released.filter(n => n.delivery_status === "unknown");
      assert.equal(uncertain.length, 1, "the lost response is recorded as an uncertain send");
      assert.deepEqual([uncertain[0].delivery_attempts, Boolean(uncertain[0].provider_message_id)], [1, false]);
      assert.ok(released.filter(n => n !== uncertain[0]).every(n => n.status === "sent" && n.provider_message_id && n.delivery_attempts === 1),
        "the other notices were accepted once");
      const droppedEmail = resend.state.dropped.find(email => email.tags.some(tag => tag.value === uncertain[0].id));
      assert.ok(droppedEmail, "the provider holds the message whose response was lost");
      assert.equal((await cron()).status(), 200);
      const afterSecondPass = (await professionalRows()).find(n => n.id === uncertain[0].id);
      assert.deepEqual([afterSecondPass.delivery_status, afterSecondPass.delivery_attempts], ["unknown", 1], "an uncertain send is never retried blindly");
      const signed = resend.signedEvent("email.delivered", droppedEmail.id);
      const recovered = await request.post(origin + "/api/webhooks/resend", { headers: { ...signed.headers, "content-type": "application/json" }, data: signed.body, maxRedirects: 0 });
      assert.equal(recovered.status(), 200, `signed provider evidence recovers the uncertain send (${recovered.status()})`);
      const reconciled = (await professionalRows()).find(n => n.id === uncertain[0].id);
      assert.deepEqual([reconciled.status, reconciled.delivery_status, reconciled.provider_message_id], ["sent", "delivered", droppedEmail.id],
        "recovered from the provider's own record (tag and recipient), not by re-sending");
      assert.equal((await cron()).status(), 200);
      for (const n of await professionalRows()) {
        assert.equal(resend.state.sent.filter(email => email.tags.some(tag => tag.value === n.id)).length, 1, "exactly one provider send per notice");
      }
      professionalNotices = { queued: queuedForProfessional.length, deniedWhileBanned: true, sentAfterReinstatement: released.length,
        uncertainSend: "lost response → unknown, not retried, recovered from signed provider evidence, one provider send" };
    }

    evidence.notificationStage = "retry";
    assert.equal((await cron()).status(), 200);
    assert.equal(byIdAfter(await rows(), rejected[0].id).delivery_attempts, 1, "no retry before the backoff interval");
    await admin.from("notifications").update({ next_send_at: new Date(Date.now() - 1000).toISOString() }).eq("id", rejected[0].id);
    assert.equal((await cron()).status(), 200);
    const retried = byIdAfter(await rows(), rejected[0].id);
    assert.deepEqual([retried.status, retried.delivery_attempts, Boolean(retried.provider_message_id)], ["sent", 2, true], "bounded retry recovered the rejected send");
    assert.equal(resend.state.sent.filter(email => email.tags.some(tag => tag.value === rejected[0].id)).length, 1, "recovered once");

    evidence.notificationStage = "delivery-truth";
    const webhook = event => request.post(origin + "/api/webhooks/resend", { headers: { ...event.headers, "content-type": "application/json" }, data: event.body, maxRedirects: 0 });
    const target = accepted[0];
    const delivered = resend.signedEvent("email.delivered", target.provider_message_id);
    const deliveredResponse = await webhook(delivered);
    assert.equal(deliveredResponse.status(), 200);
    assert.equal((await deliveredResponse.json()).delivery_status, "delivered");
    const afterDelivery = byIdAfter(await rows(), target.id);
    assert.equal(afterDelivery.delivery_status, "delivered");
    assert.ok(afterDelivery.delivered_at, "delivery time recorded from the signed event");
    const replay = await webhook(resend.signedEvent("email.delivered", target.provider_message_id, { svixId: delivered.headers["svix-id"] }));
    assert.equal((await replay.json()).duplicate, true, "replayed provider event is idempotent");
    const forged = resend.signedEvent("email.bounced", target.provider_message_id);
    forged.headers["svix-signature"] = "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    assert.equal((await webhook(forged)).status(), 401, "unsigned/forged event refused");
    const contradictory = await webhook(resend.signedEvent("email.bounced", target.provider_message_id));
    assert.equal(contradictory.status(), 200);
    assert.equal(byIdAfter(await rows(), target.id).delivery_status, "delivered", "terminal delivery state is immutable");
    const bounceTarget = accepted[1];
    assert.equal((await webhook(resend.signedEvent("email.bounced", bounceTarget.provider_message_id))).status(), 200);
    const bounced = byIdAfter(await rows(), bounceTarget.id);
    assert.deepEqual([bounced.delivery_status, bounced.error_classification], ["bounced", "bounce"], "bounce recorded as delivery truth");
    assert.equal(resend.state.unauthorized, 0, "the app always authenticated to the provider");

    evidence.notificationStage = "matter-lifecycle";
    // Canonical Matter lifecycle notifications produced by the earlier stages' state transitions,
    // dispatched by the same cron (no fixture): mapping, recipient, idempotency, exactly-once send.
    assert.equal((await cron()).status(), 200);
    const { data: lifecycle, error: lifecycleError } = await admin.from("notifications")
      .select("id,deal_id,recipient_email,type,status,delivery_status,provider_message_id,idempotency_key,delivery_attempts,metadata")
      .eq("template_id", "canonical_matter_lifecycle_v1");
    assert.equal(lifecycleError, null);
    assert.ok(lifecycle.length >= 3, `lifecycle notifications queued from canonical state events (${lifecycle.length})`);
    const lifecycleMatters = [...new Set(lifecycle.map(n => n.deal_id))];
    const { data: lifecycleDeals } = await admin.from("deals").select("id,email").in("id", lifecycleMatters);
    const emailOf = new Map(lifecycleDeals.map(d => [d.id, String(d.email ?? "").trim().toLowerCase()]));
    const stateEventIds = lifecycle.map(n => n.metadata?.state_event_id).filter(Boolean);
    const { data: stateEvents } = await admin.from("matter_state_events").select("id,matter_id").in("id", stateEventIds);
    const stateMatter = new Map(stateEvents.map(e => [e.id, e.matter_id]));
    for (const n of lifecycle) {
      assert.equal(n.recipient_email, emailOf.get(n.deal_id), "lifecycle notice addressed only to the Matter's own client");
      assert.equal(n.idempotency_key, `${n.deal_id}:${n.type}:${n.recipient_email}`, "idempotency key binds Matter, event and recipient");
      if (n.metadata?.state_event_id) assert.equal(stateMatter.get(n.metadata.state_event_id), n.deal_id, "mapped to a state event of the same Matter");
      const sends = resend.state.sent.filter(email => email.tags.some(tag => tag.value === n.id)).length;
      assert.ok(sends <= 1, `lifecycle notice sent at most once (${sends})`);
      if (n.status === "sent") assert.ok(n.provider_message_id && sends === 1, "a sent lifecycle notice has exactly one provider acceptance");
    }
    assert.equal(new Set(lifecycle.map(n => n.idempotency_key)).size, lifecycle.length, "no duplicate lifecycle notices");
    const lifecycleSent = lifecycle.filter(n => n.status === "sent");
    assert.ok(lifecycleSent.length >= 1, "lifecycle notices reached the provider");
    const terminal = lifecycleSent[0];
    assert.equal((await webhook(resend.signedEvent("email.delivered", terminal.provider_message_id))).status(), 200);
    const rewrite = await admin.from("notifications").update({ delivery_status: "bounced" }).eq("id", terminal.id);
    assert.ok(rewrite.error, "delivered lifecycle history cannot be rewritten even with the service role");
    const events = [...new Set(lifecycle.map(n => n.metadata?.event))].sort();

    evidence.notificationDelivery = {
      professional: professionalNotices,
      lifecycle: { notices: lifecycle.length, sent: lifecycleSent.length, events, recipient: "Matter client only", exactlyOnce: true, terminalImmutable: true },
      transport: "loopback synthetic Resend (RESEND_BASE_URL), synthetic recipients only",
      accepted: accepted.length + 1, rejectedThenRecovered: 1, revokedRecipientDenied: forPartner.length,
      deliveryTruth: ["delivered (signed)", "duplicate event idempotent", "forged refused", "terminal immutable", "bounced"],
      fixture: "one next_send_at advanced to stand in for the retry backoff interval",
      result: "PASS",
    };
  } finally {
    await context.close();
  }
}

function byIdAfter(list, id) {
  const found = list.find(n => n.id === id);
  assert.ok(found, `notification ${id} present`);
  return found;
}

// After every corridor stage: each canonical Matter state event that maps to a client notification
// has exactly one notice, addressed to that Matter's client, accepted by the provider exactly once.
export async function exerciseLifecycleNotificationCompletion({ admin, evidence, resend, origin, cronSecret, browser }) {
  const context = await browser.newContext();
  try {
    const cron = await context.request.get(origin + "/api/cron/notification-reconcile", { headers: { authorization: `Bearer ${cronSecret}` }, maxRedirects: 0 });
    assert.equal(cron.status(), 200);
    const second = await context.request.get(origin + "/api/cron/notification-reconcile", { headers: { authorization: `Bearer ${cronSecret}` }, maxRedirects: 0 });
    assert.equal(second.status(), 200, "a second reconcile pass is a no-op");
    const { data: pending, error: pendingError } = await admin.rpc("pending_matter_notification_events");
    assert.equal(pendingError, null);
    assert.deepEqual(pending, [], "every mapped state event has its notice");
    const { data: notices, error } = await admin.from("notifications")
      .select("id,deal_id,recipient_email,status,provider_message_id,idempotency_key,metadata")
      .eq("template_id", "canonical_matter_lifecycle_v1");
    assert.equal(error, null);
    const matterIds = [...new Set(notices.map(n => n.deal_id))];
    const { data: matters } = await admin.from("deals").select("id,email").in("id", matterIds);
    const email = new Map(matters.map(m => [m.id, String(m.email ?? "").trim().toLowerCase()]));
    const byStateEvent = new Map();
    for (const n of notices) {
      assert.equal(n.recipient_email, email.get(n.deal_id), "notice addressed to the Matter's own client");
      const sends = resend.state.sent.filter(sent => sent.tags.some(tag => tag.value === n.id)).length;
      assert.ok(sends <= 1, `at most one provider send per notice (${sends})`);
      if (n.status === "sent") assert.equal(sends, 1, "a sent notice has exactly one provider acceptance");
      const key = n.metadata?.state_event_id;
      if (key) { assert.ok(!byStateEvent.has(key), "one notice per state event"); byStateEvent.set(key, n); }
    }
    const events = {};
    for (const n of notices) events[n.metadata?.event] = (events[n.metadata?.event] ?? 0) + 1;
    const unsent = notices.filter(n => n.status !== "sent").length;
    evidence.lifecycleNotificationCompletion = { matters: matterIds.length, notices: notices.length, events, unsent, pendingStateEvents: 0, result: "PASS" };
  } finally {
    await context.close();
  }
}
