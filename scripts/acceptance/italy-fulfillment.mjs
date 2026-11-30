// Italy corridor fulfillment acceptance on the disposable stack, through real routes and
// sessions: a receiving authority with a sourced TRANSLATION requirement, a governed
// translation of an exact source version (assignment, lineage-bound submission, refused
// self-QC, independent QC), the identifier-requirements authority for the Matter, and the
// unchanged Italy codice fiscale release gate. The authority and its source are synthetic
// fixtures recorded through the operator route; no real authority requirement is asserted.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
async function syntheticPdf(text) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText(text, { x: 72, y: 700, size: 12, font: await pdf.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

export async function exerciseItalyFulfillment({ browser, origin, admin, credentials, evidence, users }) {
  const contexts = [];
  const signIn = async login => {
    const context = await browser.newContext();
    contexts.push(context);
    if (login) {
      const response = await context.request.post(origin + "/api/auth/login", { headers: { origin }, data: login, maxRedirects: 0 });
      assert.equal(response.status(), 200, "sign-in");
    }
    return context;
  };
  const post = (c, path, data = {}) => c.request.post(origin + path, { headers: { origin }, data, maxRedirects: 0 });
  const get = (c, path) => c.request.get(origin + path, { maxRedirects: 0 });
  const json = async (response, label) => {
    const body = await response.json().catch(() => ({}));
    assert.ok(response.ok(), `${label} → ${response.status()} ${String(body.error ?? body.code ?? "")}`);
    return body;
  };
  const italy = { checks: [], authority: "SYNTHETIC_FIXTURE" };
  evidence.italyFulfillment = italy;
  const step = name => { evidence.italyStage = name; };
  const pass = id => italy.checks.push(id);

  try {
    step("provision");
    for (const bucket of ["documents", "deal-documents"]) {
      const created = await admin.storage.createBucket(bucket, { public: false });
      assert.ok(!created.error || /exist/i.test(created.error.message), `bucket ${bucket}`);
    }
    const clientLogin = { email: `italy-client.${randomUUID()}@example.invalid`, password: randomUUID() };
    const createdClient = await admin.auth.admin.createUser({ ...clientLogin, email_confirm: true, app_metadata: { role: "client" } });
    assert.ok(createdClient.data.user?.id);
    users.push(createdClient.data.user.id);
    const matterId = randomUUID();
    const inserted = await admin.from("deals").insert({
      id: matterId, deal_id: `SIM-IT-${matterId.slice(0, 8)}`, email: clientLogin.email, client_name: "Synthetic Italy Client",
      document_type: "Birth Certificate", origin_state: "Florida", destination_country: "Italy", apostille_required: true,
      status: "intake_received", payment_status: "unpaid", payment_confirmed: false, amount_due: 0, amount_paid: 0, currency: "USD",
    });
    assert.equal(inserted.error, null, inserted.error?.message);

    const founder = await signIn(credentials.get("release-founder"));
    const coordinator = await signIn(credentials.get("operator"));
    const client = await signIn(clientLogin);

    step("source-document");
    const source = await syntheticPdf("SYNTHETIC VITAL RECORD - NOT A LEGAL DOCUMENT");
    const uploaded = await json(await client.request.post(origin + `/api/portal/me/upload?deal_id=${matterId}`, {
      headers: { origin }, maxRedirects: 0,
      multipart: { file: { name: "birth-certificate.pdf", mimeType: "application/pdf", buffer: source }, label: "Synthetic birth certificate" },
    }), "client upload");
    const sourceVersion = (await admin.from("document_versions").select("id,file_hash").eq("matter_id", matterId).eq("stage", "intake_upload")
      .contains("metadata", { document_id: uploaded.document_id }).single()).data;
    assert.equal(sourceVersion.file_hash, sha256(source));
    pass("SOURCE_VERSION");

    step("receiving-authority");
    const authorityBody = { authority_name: "Synthetic Comune (acceptance fixture)", authority_type: "comune", country: "Italy", city: "Synthetic" };
    assert.equal((await post(coordinator, "/api/dashboard/receiving-authorities", authorityBody)).status(), 403, "coordinator cannot create authorities");
    const authority = await json(await post(founder, "/api/dashboard/receiving-authorities", authorityBody), "create receiving authority");
    const authorityId = authority.authority?.id ?? authority.id;
    assert.ok(authorityId, "authority id");
    const requirementsPath = `/api/dashboard/receiving-authorities/${authorityId}/requirements`;
    const reviewDueAt = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
    const unsourced = await post(founder, requirementsPath, { action: "record", requirement: "TRANSLATION", status: "REQUIRED", documentCategory: "vital_record" });
    assert.equal(unsourced.status(), 422, "a REQUIRED statement needs a source");
    const recorded = await json(await post(founder, requirementsPath, {
      action: "record", requirement: "TRANSLATION", status: "REQUIRED", documentCategory: "vital_record",
      detail: "Synthetic acceptance statement: Italian translation of the apostilled record.",
      sourceUrl: "https://example.invalid/synthetic-official-guidance", sourceType: "OFFICIAL_GUIDANCE",
      sourceTitle: "Synthetic acceptance source", reviewDueAt, evaluateCategory: "vital_record",
    }), "record translation requirement");
    const rule = recorded.rules.find(r => r.requirement === "TRANSLATION" && !r.superseded_at);
    assert.ok(rule, "translation requirement recorded");
    const unknowns = recorded.evaluation.findings?.filter?.(f => f.state === "UNKNOWN").length ?? null;
    italy.unresolvedAuthorityRequirements = unknowns;
    pass("SOURCED_AUTHORITY_REQUIREMENT");

    step("translation");
    const jobsPath = `/api/dashboard/matters/${matterId}/translations`;
    const openBody = {
      source_version_id: sourceVersion.id, source_language: "en", target_language: "it", translation_type: "certified",
      requirement_basis: "RECEIVING_AUTHORITY_REQUIREMENT", requirement_rule_id: rule.id,
    };
    assert.equal((await post(client, jobsPath, openBody)).status(), 403, "client cannot open translation jobs");
    assert.equal((await post(founder, jobsPath, { ...openBody, requirement_rule_id: null })).status(), 422, "authority basis needs the rule");
    const opened = await json(await post(founder, jobsPath, openBody), "open translation job");
    assert.equal(opened.status, "REQUESTED");
    assert.equal((await json(await post(founder, jobsPath, openBody), "replay open")).duplicate, true);
    const jobPath = `/api/dashboard/translations/${opened.job_id}`;
    await json(await post(coordinator, jobPath, { action: "assign", expected_status: "REQUESTED", translator_reference: "vendor:synthetic-translator" }), "assign");
    assert.equal((await post(coordinator, jobPath, { action: "assign", expected_status: "REQUESTED", translator_reference: "vendor:x" })).status(), 409, "stale view refused");

    const custodyPath = `/api/dashboard/custody/${matterId}`;
    const translationBytes = await syntheticPdf("TRADUZIONE SINTETICA - NON E UN DOCUMENTO LEGALE");
    const translatedVersion = (await json(await founder.request.post(origin + custodyPath, {
      headers: { origin }, maxRedirects: 0,
      multipart: { file: { name: "traduzione.pdf", mimeType: "application/pdf", buffer: translationBytes }, stage: "translation", request_id: randomUUID(), parent_id: sourceVersion.id },
    }), "upload translation version")).version_id;
    await json(await post(coordinator, jobPath, { action: "submit", expected_status: "ASSIGNED", translated_version_id: translatedVersion }), "submit translation");
    assert.equal((await post(coordinator, jobPath, { action: "qc_pass", expected_status: "SUBMITTED", reason: "Self review" })).status(), 403, "submitter cannot QC");
    const qc = await json(await post(founder, jobPath, { action: "qc_pass", expected_status: "SUBMITTED", reason: "Independent QC against the exact source version" }), "independent QC");
    assert.equal(qc.status, "QC_PASSED");
    const listed = await json(await get(founder, jobsPath), "translation readiness");
    assert.equal(listed.readiness.ready, true);
    assert.equal(listed.readiness.release_gate, "NOT_ENFORCED_PENDING_APPROVAL");
    assert.equal(listed.jobs[0].translated_sha256, sha256(translationBytes));
    assert.equal((await get(client, jobsPath)).status(), 403, "client cannot read operator translation records");
    pass("TRANSLATION_LINEAGE_AND_INDEPENDENT_QC");

    step("identifier-authority");
    const identifierPath = `/api/dashboard/matters/${matterId}/identifier-requirements?identifier_type=codice_fiscale`;
    const vital = await json(await get(founder, identifierPath + "&document_family=vital_record"), "identifier requirement (vital record)");
    assert.equal(vital.decision.classification, "REVIEW_REQUIRED", "proposed policies resolve to governed review");
    assert.equal(vital.decision.releaseEffect, "GOVERNED_REVIEW");
    assert.equal(vital.production_release_gate, "UNCHANGED");
    assert.equal(vital.identifier_lock, "NONE");
    const unknownUse = await json(await get(founder, identifierPath + "&transaction_type=tourism"), "identifier requirement (no policy)");
    assert.equal(unknownUse.decision.classification, "UNKNOWN", "no applicable policy is never a bypass");
    assert.equal((await get(client, identifierPath)).status(), 403);
    pass("IDENTIFIER_AUTHORITY_GOVERNED_REVIEW");

    step("italy-release-gate");
    const releaseGate = await admin.rpc("record_document_release", { p_actor: randomUUID(), p_matter: matterId, p_versions: [translatedVersion] });
    assert.ok(releaseGate.error, "an unsettled Italy Matter cannot release");
    const definition = await admin.rpc("matter_translation_readiness", { p_matter: matterId });
    assert.equal(definition.data.release_gate, "NOT_ENFORCED_PENDING_APPROVAL");
    pass("RELEASE_POLICY_UNCHANGED");

    italy.result = "PASS";
  } catch (error) {
    if (error?.code === "ERR_ASSERTION") italy.failure = String(error.message).split("\n")[0].slice(0, 300);
    throw error;
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
  }
}
