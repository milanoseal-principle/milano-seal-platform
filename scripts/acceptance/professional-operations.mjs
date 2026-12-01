// Professional workspace acceptance against the disposable stack: public registration,
// admin activation, professional Matter submission through the canonical intake,
// attribution, tracking, isolation and denial of operator/financial authority.
// Fixture: linking the profile to the synthetic professional account stands in for
// accepting the activation email invite, which a mail-less disposable stack cannot deliver.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";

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

    evidence.professionalStage = "secure-document-submission";
    for (const bucket of ["documents", "deal-documents"]) {
      const created = await admin.storage.createBucket(bucket, { public: false });
      assert.ok(!created.error || /exist/i.test(created.error.message), `bucket ${bucket}`);
    }
    const pdf = async text => {
      const doc = await PDFDocument.create();
      doc.addPage([612, 792]).drawText(text, { x: 72, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
      return Buffer.from(await doc.save({ useObjectStreams: false }));
    };
    const docsPath = `/api/professional/matters/${referred[0].id}/documents`;
    const uploadAs = (s, bytes, extra = {}, type = "application/pdf") => s.post(origin + docsPath, { headers: { origin }, maxRedirects: 0,
      multipart: { file: { name: "client-poa.pdf", mimeType: type, buffer: bytes }, label: "Client power of attorney (draft)", ...extra } });
    const firstBytes = await pdf("SYNTHETIC PROFESSIONAL SUBMISSION - NOT A LEGAL DOCUMENT");
    assert.equal((await uploadAs(otherSession, firstBytes)).status(), 404, "another professional cannot submit to this Matter");
    assert.equal((await uploadAs(anonymous, firstBytes)).status(), 401, "anonymous submission refused");
    assert.equal((await uploadAs(professional, Buffer.from("not a pdf"), {}, "text/plain")).status(), 415, "unsupported type refused");
    const first = await uploadAs(professional, firstBytes);
    assert.equal(first.status(), 201, `professional submission → ${first.status()}`);
    const firstBody = await first.json();
    assert.equal(firstBody.sha256, createHash("sha256").update(firstBytes).digest("hex"), "exact file hash recorded");
    const stored = (await admin.from("document_versions").select("matter_id,stage,approval_status,storage_path,metadata").eq("id", firstBody.version_id).single()).data;
    assert.deepEqual([stored.matter_id, stored.stage, stored.approval_status], [referred[0].id, "intake_upload", "pending_review"]);
    assert.equal(stored.metadata.source, "professional");
    const publicUrl = admin.storage.from("documents").getPublicUrl(stored.storage_path).data.publicUrl;
    assert.notEqual((await fetch(publicUrl)).status, 200, "stored privately (no public object URL)");
    const custodyEvents = (await admin.from("custody_ledger").select("event,metadata").eq("deal_id", referred[0].id).eq("event", "DOC_RECEIVED")).data;
    assert.ok(custodyEvents.some(e => e.metadata?.document_version_id === firstBody.version_id), "custody records the submission");
    const custodyPath = `/api/dashboard/custody/${referred[0].id}`;
    const review = (s, action, versionId, hash, reason) => s.post(origin + custodyPath, { headers: { origin }, maxRedirects: 0,
      data: { action, version_id: versionId, expected_sha256: hash, reason } });
    assert.ok((await review(professional, "reject", firstBody.version_id, firstBody.sha256, "Professional cannot review its own work")).status() >= 400, "professional cannot review");
    assert.equal((await uploadAs(professional, await pdf("SECOND"), { replaces_version_id: firstBody.version_id })).status(), 409, "only a rejected submission can be corrected");
    assert.equal((await review(founderAdmin, "reject", firstBody.version_id, "0".repeat(64), "Wrong hash cannot be rejected")).status(), 409, "decision bound to exact bytes");
    assert.equal((await review(founderAdmin, "reject", firstBody.version_id, firstBody.sha256, "Unsigned draft; please submit the executed original")).status(), 200, "operator rejection");
    const correctedBytes = await pdf("SYNTHETIC CORRECTED PROFESSIONAL SUBMISSION - NOT A LEGAL DOCUMENT");
    assert.equal((await uploadAs(otherSession, correctedBytes, { replaces_version_id: firstBody.version_id })).status(), 404, "another professional cannot correct");
    const corrected = await uploadAs(professional, correctedBytes, { replaces_version_id: firstBody.version_id });
    assert.equal(corrected.status(), 201, `corrected submission → ${corrected.status()}`);
    const correctedBody = await corrected.json();
    assert.equal(correctedBody.corrected, true);
    assert.equal((await admin.from("document_versions").select("parent_version_id").eq("id", correctedBody.version_id).single()).data.parent_version_id, firstBody.version_id, "version lineage");
    assert.equal((await review(founderAdmin, "approve", correctedBody.version_id, correctedBody.sha256, "Synthetic acceptance founder review of the corrected submission")).status(), 200);
    const history = await (await professional.get(origin + docsPath, { maxRedirects: 0 })).json();
    assert.deepEqual(history.submissions.map(row => row.approval_status), ["rejected", "approved"], "submission history persists");
    assert.ok(!JSON.stringify(history).includes("storage_path") && !JSON.stringify(history).includes("professional/"), "no storage paths exposed");
    assert.equal((await otherSession.get(origin + docsPath, { maxRedirects: 0 })).status(), 404, "cross-professional history denied");
    const { data: submissionActivity } = await admin.from("activity_logs").select("action").eq("deal_id", referred[0].id).eq("action", "professional_document_submitted");
    assert.equal(submissionActivity.length, 2, "audit correlation for both submissions");
    evidence.professionalDocuments = "SUBMIT_REJECT_CORRECT_APPROVE";

    evidence.professionalStage = "rendered-document-workspace";
    const rendered = {};
    for (const [label, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
      const context = await browser.newContext({ viewport });
      contexts.push(context);
      assert.equal((await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: professionalLogin, maxRedirects: 0 })).status(), 200);
      const page = await context.newPage();
      await page.goto(origin + "/professional/matters", { waitUntil: "domcontentloaded", timeout: 90000 });
      const section = page.getByRole("region", { name: new RegExp(`^Documents for ${referred[0].deal_id}`) });
      const historyList = section.getByRole("list", { name: "Submission history" });
      await historyList.waitFor({ timeout: 60000 });
      const rowCount = async () => historyList.getByRole("listitem").count();
      const before = await rowCount();
      if (label === "desktop") {
        assert.equal(before, 2, "rendered history shows both persisted submissions");
        assert.ok(await section.getByText("Correction requested").isVisible(), "rejected status rendered");
        assert.ok(await section.getByText("Approved").isVisible(), "approved status rendered");
        assert.ok(await section.getByText("Unsigned draft; please submit the executed original").isVisible(), "review feedback rendered");
        assert.equal(await section.getByRole("button", { name: "Submit corrected document" }).count(), 0, "an already corrected rejection offers no second correction");
      }
      const fileInput = section.getByLabel(/Add a document|Corrected file/);
      await fileInput.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain text") });
      await section.getByRole("button", { name: /^Submit/ }).click();
      await section.getByText("Only PDF, JPEG or PNG files can be submitted.").waitFor({ timeout: 15000 });
      assert.equal(await rowCount(), before, "client-side validation records nothing");
      const bytes = await pdf(`SYNTHETIC RENDERED ${label.toUpperCase()} SUBMISSION - NOT A LEGAL DOCUMENT`);
      await fileInput.setInputFiles({ name: `rendered-${label}.pdf`, mimeType: "application/pdf", buffer: bytes });
      await section.getByRole("button", { name: /^Submit document$/ }).click();
      await section.getByText("Document submitted for review.").waitFor({ timeout: 60000 });
      await page.reload({ waitUntil: "domcontentloaded" });
      await historyList.waitFor({ timeout: 60000 });
      assert.equal(await rowCount(), before + 1, "upload persists across reload");
      const row = historyList.getByRole("listitem").filter({ hasText: `rendered-${label}.pdf` });
      assert.ok(await row.getByText("Pending review").isVisible(), "new submission pending review");
      const { data: persisted } = await admin.from("document_versions").select("id,file_hash,approval_status").eq("matter_id", referred[0].id).eq("file_name", `rendered-${label}.pdf`);
      assert.equal(persisted.length, 1);
      assert.equal(persisted[0].file_hash, createHash("sha256").update(bytes).digest("hex"), "rendered upload stores the exact bytes");
      if (label === "mobile") {
        assert.equal((await review(founderAdmin, "reject", persisted[0].id, persisted[0].file_hash, "Synthetic rendered correction request: rescan page two")).status(), 200);
        await page.reload({ waitUntil: "domcontentloaded" });
        await historyList.waitFor({ timeout: 60000 });
        await section.getByRole("button", { name: "Submit corrected document" }).click();
        const correctedRendered = await pdf("SYNTHETIC RENDERED CORRECTION - NOT A LEGAL DOCUMENT");
        await section.getByLabel(/Corrected file/).setInputFiles({ name: "rendered-mobile-corrected.pdf", mimeType: "application/pdf", buffer: correctedRendered });
        await section.getByRole("button", { name: "Submit correction" }).click();
        await section.getByText("Corrected document submitted for review.").waitFor({ timeout: 60000 });
        const { data: lineage } = await admin.from("document_versions").select("parent_version_id").eq("file_name", "rendered-mobile-corrected.pdf").single();
        assert.equal(lineage.parent_version_id, persisted[0].id, "rendered correction carries lineage");
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 1, `no horizontal scroll on mobile (${overflow}px)`);
      }
      rendered[label] = "PASS";
    }
    evidence.professionalDocumentsRendered = rendered;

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

    // Revocation of the professional account through the canonical governed account route
    // (govern_sign_in_account) and the Auth ban, replayed against the still-held session.
    evidence.professionalStage = "revoked-professional-denial";
    const professionalPageContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    contexts.push(professionalPageContext);
    assert.equal((await professionalPageContext.request.post(origin + "/api/auth/login", { headers: { origin }, data: professionalLogin, maxRedirects: 0 })).status(), 200);
    const professionalPage = await professionalPageContext.newPage();
    const surfaces = async heldSession => {
      const upload = await heldSession.post(origin + docsPath, { headers: { origin }, maxRedirects: 0,
        multipart: { file: { name: "revoked.pdf", mimeType: "application/pdf", buffer: await pdf("SYNTHETIC REVOKED PROBE") }, label: "Revoked probe" } });
      return {
        matters: (await heldSession.get(origin + "/api/professional/matters", { maxRedirects: 0 })).status(),
        documentHistory: (await heldSession.get(origin + docsPath, { maxRedirects: 0 })).status(),
        documentUpload: upload.status(),
        handoff: (await post(heldSession, "/api/professional/handoff", { destination_country: "Italy", document_type: "Power of Attorney" })).status(),
        matterSubmission: (await post(heldSession, "/api/professional/matters", { client_name: "Revoked probe", destination_country: "Italy", document_type: "affidavit" })).status(),
      };
    };
    for (const path of ["/api/professional/matters", docsPath]) {
      assert.equal((await professional.get(origin + path, { maxRedirects: 0 })).status(), 200, `active professional reads ${path} before revocation`);
    }
    const versionsBaseline = (await admin.from("document_versions").select("id", { count: "exact", head: true }).eq("matter_id", referred[0].id)).count;
    const mattersBefore = (await admin.from("deals").select("id", { count: "exact", head: true }).eq("professional_profile_id", profileId)).count;
    const governed = async (disabled, reason) => {
      const before = (await admin.auth.admin.getUserById(professionalUserId)).data.user.app_metadata;
      const response = await post(founderAdmin, "/api/admin/accounts", { account: professionalUserId, expectedRole: String(before.role), expectedDisabled: before.disabled === true,
        role: String(before.role), disabled, reason });
      assert.equal(response.status(), 200, `governed ${disabled ? "disable" : "enable"} → ${response.status()}`);
    };
    const denied = async (label, heldSession) => {
      const statuses = await surfaces(heldSession);
      for (const [family, status] of Object.entries(statuses)) assert.ok([401, 403].includes(status), `${label} professional ${family} denied (got ${status})`);
      await professionalPage.goto(origin + "/professional/matters", { waitUntil: "domcontentloaded", timeout: 90000 });
      assert.ok(!new URL(professionalPage.url()).pathname.startsWith("/professional/matters")
        || await professionalPage.getByRole("region", { name: /^Documents for / }).count() === 0, `${label} professional dashboard denied (${professionalPage.url()})`);
      return statuses;
    };
    await governed(true, "Synthetic professional suspension for revocation acceptance");
    const disabledStatuses = await denied("disabled", professional);
    await governed(false, "Synthetic reinstatement after revocation acceptance");
    assert.equal((await professional.get(origin + "/api/professional/matters", { maxRedirects: 0 })).status(), 200, "reinstated professional regains access with the same session");
    assert.equal((await admin.auth.admin.updateUserById(professionalUserId, { ban_duration: "87600h" })).error, null);
    const bannedStatuses = await denied("banned", professional);
    const versionsAfter = (await admin.from("document_versions").select("id", { count: "exact", head: true }).eq("matter_id", referred[0].id)).count;
    const mattersAfter = (await admin.from("deals").select("id", { count: "exact", head: true }).eq("professional_profile_id", profileId)).count;
    assert.equal(versionsAfter, versionsBaseline, "revoked uploads stored nothing");
    assert.equal(mattersAfter, mattersBefore, "revoked submissions created no Matter");
    const { count: professionalNotes } = await admin.from("notifications").select("id", { count: "exact", head: true }).eq("recipient_email", professionalLogin.email.toLowerCase());
    evidence.revokedProfessionalDenial = {
      disabled: disabledStatuses, banned: bannedStatuses, dashboard: "denied (no document workspace rendered)",
      reinstatement: "same session regains access after governed reinstatement", storedNothing: true,
      staleSessionAuthorization: "none (session issued before revocation, role re-read per request)",
      notificationsAddressedToProfessional: professionalNotes ?? 0,
      documentDownload: "no professional document-download route exists (history exposes no storage paths)",
      result: "PASS",
    };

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
