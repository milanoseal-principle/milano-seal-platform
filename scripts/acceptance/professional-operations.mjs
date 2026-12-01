// Professional workspace acceptance against the disposable stack: public registration,
// admin activation, professional Matter submission through the canonical intake,
// attribution, tracking, isolation and denial of operator/financial authority.
// Fixture: linking the profile to the synthetic professional account stands in for
// accepting the activation email invite, which a mail-less disposable stack cannot deliver.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function exerciseProfessionalOperations({ browser, origin, admin, matterId, credentials, accountIds, evidence, users }) {
  const contexts = [];
  const session = async login => {
    const context = await browser.newContext();
    contexts.push(context);
    if (login) {
      const response = await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: login, maxRedirects: 0 });
      assert.equal(response.status(), 200, "sign-in");
    }
    return context.request;
  };
  const post = (s, path, data = {}) => s.post(origin + path, { headers: { origin }, data, maxRedirects: 0 });
  const patch = (s, path, data = {}) => s.patch(origin + path, { headers: { origin }, data, maxRedirects: 0 });

  try {
    const founderAdmin = await session(credentials.get("release-founder"));
    const anonymous = await session(null);
    const professionalLogin = credentials.get("professional");
    const professionalUserId = accountIds.get("professional");

    evidence.professionalStage = "registration";
    const registration = { firm_name: "Synthetic Counsel LLP", contact_name: "Synthetic Attorney", email: professionalLogin.email };
    const registered = await post(anonymous, "/api/professional/profile", registration);
    assert.equal(registered.status(), 200, `public registration → ${registered.status()}`);
    assert.equal((await post(anonymous, "/api/professional/profile", registration)).status(), 200, "re-registration is idempotent");
    const { data: profiles } = await admin.from("professional_profiles").select("id,status,user_id").eq("email", professionalLogin.email);
    assert.equal(profiles.length, 1, "one profile per email");
    const profileId = profiles[0].id;
    assert.equal(profiles[0].status, "prospect");

    evidence.professionalStage = "activation";
    const professional = await session(professionalLogin);
    assert.equal((await post(professional, `/api/admin/professionals/${profileId}/activate`)).status(), 403, "professional cannot self-activate");
    assert.equal((await professional.get(origin + "/api/professional/matters", { maxRedirects: 0 })).status(), 404, "no linked profile yet");
    const linked = await admin.from("professional_profiles").update({ user_id: professionalUserId }).eq("id", profileId);
    assert.equal(linked.error, null);
    const activated = await post(founderAdmin, `/api/admin/professionals/${profileId}/activate`);
    assert.ok(activated.ok(), `activation → ${activated.status()}`);
    const { data: active } = await admin.from("professional_profiles").select("status,user_id").eq("id", profileId).single();
    assert.equal(active.user_id, professionalUserId);
    assert.equal(active.status, "active");

    evidence.professionalStage = "profile-maintenance";
    const account = await professional.get(origin + "/api/professional/account", { maxRedirects: 0 });
    assert.equal(account.status(), 200);
    const updated = await patch(professional, "/api/professional/account", { firm_name: "Synthetic Counsel LLP", contact_name: "Synthetic Attorney, Esq.", phone: "+1 555 0100" });
    assert.ok(updated.ok(), `profile update → ${updated.status()}`);

    evidence.professionalStage = "matter-submission";
    const clientEmail = `professional-client.${randomUUID()}@example.invalid`;
    const submission = {
      client_name: "Synthetic Referred Client", client_email: clientEmail, document_type: "Power of Attorney",
      document_origin: "Florida", destination_country: "Italy", document_count: 2, execution_posture: "signature_needed",
    };
    assert.equal((await post(professional, "/api/professional/matters", { ...submission, client_email: "not-an-email" })).status(), 400);
    const submitted = await post(professional, "/api/professional/matters", submission);
    const submittedBody = await submitted.json().catch(() => ({}));
    evidence.professionalSubmissionStatus = submitted.status();
    assert.ok(submitted.ok(), `professional Matter submission → ${submitted.status()} ${typeof submittedBody.error === "string" ? submittedBody.error : ""}`);
    const { data: referred } = await admin.from("deals").select("id,deal_id,professional_profile_id,payment_confirmed,quote_approved_at").eq("email", clientEmail);
    assert.equal(referred.length, 1, "exactly one canonical Matter");
    assert.equal(referred[0].professional_profile_id, profileId, "attribution persisted");
    assert.equal(referred[0].payment_confirmed, false);

    evidence.professionalStage = "tracking-and-isolation";
    const listed = await professional.get(origin + "/api/professional/matters", { maxRedirects: 0 });
    assert.equal(listed.status(), 200);
    const listedBody = await listed.json();
    const ids = JSON.stringify(listedBody);
    assert.ok(ids.includes(referred[0].deal_id) || ids.includes(referred[0].id), "professional tracks its referred Matter");
    assert.ok(!ids.includes(matterId), "unrelated client Matter not visible");
    assert.doesNotMatch(ids, /amount_paid|wise_reference|internal_notes|payment_link/i, "no internal financial or provider fields");
    assert.ok(typeof listedBody.acceptance_notice === "string" && listedBody.acceptance_notice.length > 0, "receiving-authority disclaimer present");

    const otherEmail = `professional-other.${randomUUID()}@example.invalid`;
    const otherPassword = randomUUID();
    const other = await admin.auth.admin.createUser({ email: otherEmail, password: otherPassword, email_confirm: true, app_metadata: { role: "professional" } });
    assert.ok(other.data.user?.id);
    users.push(other.data.user.id);
    await admin.from("professional_profiles").insert({ firm_name: "Other Synthetic Firm", contact_name: "Other", email: otherEmail, status: "active", user_id: other.data.user.id });
    const otherSession = await session({ email: otherEmail, password: otherPassword });
    const otherList = JSON.stringify(await (await otherSession.get(origin + "/api/professional/matters", { maxRedirects: 0 })).json());
    assert.ok(!otherList.includes(referred[0].deal_id), "cross-professional isolation");

    evidence.professionalStage = "handoff-link";
    const handoff = await post(professional, "/api/professional/handoff", { destination_country: "Italy", document_type: "Power of Attorney" });
    assert.equal(handoff.status(), 200, `handoff → ${handoff.status()}`);
    const { url, referral_reference: handoffRef } = await handoff.json();
    const link = new URL(url);
    assert.equal(link.pathname, "/intake");
    assert.equal(link.searchParams.get("pro"), profileId);
    assert.equal(link.searchParams.get("ref"), handoffRef);
    assert.doesNotMatch(url, /@|client|email|phone/i, "the link carries no client facts");
    assert.equal((await post(otherSession, "/api/professional/handoff", {})).status(), 200, "each professional issues its own links");

    const clientSubmission = async (email, reference) => {
      const context = await browser.newContext();
      contexts.push(context);
      const data = { name: "Synthetic Handoff Client", email, document_type: "power of attorney", country: "Italy",
        professional_profile_id: profileId, referral_reference: reference };
      let response = await context.request.post(origin + "/api/intake", { data, timeout: 90000 });
      if (response.status() === 428) response = await context.request.post(origin + "/api/intake", { data, timeout: 90000 });
      assert.ok(response.ok(), `handoff intake → ${response.status()}`);
      const { data: rows } = await admin.from("deals").select("id,deal_id,professional_profile_id,referral_source_type,referral_reference").eq("email", email);
      assert.equal(rows.length, 1, "one Matter per handoff submission");
      return rows[0];
    };
    const handedOff = await clientSubmission(`handoff-client.${randomUUID()}@example.invalid`, handoffRef);
    assert.equal(handedOff.professional_profile_id, profileId, "signed handoff attributes the Matter");
    assert.equal(handedOff.referral_reference, handoffRef);
    assert.ok(String(handedOff.referral_source_type ?? "").length > 0, "referral source type recorded");
    const tampered = handoffRef.slice(0, -1) + (handoffRef.endsWith("A") ? "B" : "A");
    const forged = await clientSubmission(`forged-client.${randomUUID()}@example.invalid`, tampered);
    assert.equal(forged.professional_profile_id, null, "a tampered reference fails closed to an unattributed Matter");
    const tracked = JSON.stringify(await (await professional.get(origin + "/api/professional/matters", { maxRedirects: 0 })).json());
    assert.ok(tracked.includes(handedOff.deal_id), "professional tracks the handed-off Matter");
    assert.ok(!tracked.includes(forged.deal_id), "forged attribution is not visible to the professional");
    const view = JSON.parse(tracked).matters.find(m => m.matterReference === handedOff.deal_id);
    for (const field of ["stage", "nextAction", "paymentPosture", "executionPosture", "authenticationStage", "courierStage"]) {
      assert.ok(typeof view[field] === "string" && view[field].length > 0, `status visibility: ${field}`);
    }
    const moneyKeys = Object.keys(view).filter(key => /amount|total|fee|margin|price|balance|retainer|paid/i.test(key));
    assert.deepEqual(moneyKeys, [], "no amounts or margins in the professional view");
    assert.ok(!/\$\s?\d/.test(JSON.stringify(view)), "no currency figures in the professional view");

    evidence.professionalStage = "authority-denial";
    const matterBefore = await admin.from("deals").select("status,quote_approved_at,payment_confirmed").eq("id", referred[0].id).single();
    for (const [family, path, body] of [
      ["operator-quote", `/api/deals/${referred[0].id}/quote`, { base_price: 1 }],
      ["release", `/api/deals/${referred[0].id}/release`, {}],
      ["operator-matter-status", `/api/admin/matters/${referred[0].id}/status`, { status: "completed" }],
      ["financial-review", "/api/admin/wise/reconciliation-exceptions", { action: "review_final_balance", eventId: randomUUID(), disposition: "reviewed", notes: "x" }],
    ]) {
      const status = (await post(professional, path, body)).status();
      assert.ok([401, 403].includes(status), `professional ${family} denied (got ${status})`);
    }
    const matterAfter = await admin.from("deals").select("status,quote_approved_at,payment_confirmed").eq("id", referred[0].id).single();
    assert.deepEqual(matterAfter.data, matterBefore.data);

    evidence.professionalOperations = {
      registration: "public, idempotent per email", activation: "founder_admin only; professional self-activation denied",
      fixtures: ["profile linked to synthetic account in place of the emailed invite"],
      submission: "canonical intake, one Matter, attribution persisted, unpaid", tracking: "own referred Matter visible with disclaimer",
      handoff: "signed link without client facts; client intake attributed; tampered reference unattributed and hidden",
      statusVisibility: ["stage", "nextAction", "paymentPosture", "executionPosture", "authenticationStage", "courierStage"],
      isolation: ["unrelated client Matter hidden", "other professional cannot see it", "no internal financial fields"],
      authorityDenied: ["operator-quote", "release", "operator-matter-status", "financial-review"],
      result: "PASS",
    };
  } catch (error) {
    // Stage-authored assertion labels and status codes only.
    if (error?.code === "ERR_ASSERTION") evidence.professionalFailure = String(error.message).split("\n")[0].slice(0, 300);
    throw error;
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
