// Notification delivery acceptance through the real dispatcher (cron reconcile) and the real
// Resend webhook, against the loopback synthetic provider. Uses the Alliance assignment
// notifications queued by the alliance-operations stage (synthetic @example.invalid recipients).
// Verifies: provider acceptance only for re-authorized recipients, send-time denial for a revoked
// account, definitive rejection → bounded retry → acceptance, idempotency key passed to the
// provider, signed delivery evidence, duplicate and unsigned events, and terminal immutability.
// The only fixture is advancing one row's next_send_at (standing in for the backoff interval).
import assert from "node:assert/strict";

export async function exerciseNotificationDelivery({ browser, origin, admin, credentials, evidence, resend, cronSecret }) {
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

    evidence.notificationDelivery = {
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
