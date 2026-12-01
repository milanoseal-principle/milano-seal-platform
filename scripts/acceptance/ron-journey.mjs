// Signed-in, database-backed RON journey on the disposable stack.
//
// Every Milano step runs through the real application routes with real sessions:
// client upload, scheduling, provider session creation, document submission,
// provider webhooks, executed-document capture, statutory evidence, Milano
// verification and completion, execution QA, recording/records authorization,
// founder version approval, governed release with duplicate prevention, and
// client delivery. Two things are synthetic and labeled as such:
//  - BlueNotary is a loopback test double (startSyntheticBlueNotary); the app is
//    pointed at it through BLUENOTARY_BASE_URL, so no provider request leaves the host.
//  - Wise settlement evidence is recorded through the canonical settlement RPCs with
//    synthetic references, as in the commercial-checkout stage. No money moves.
// The Matter's quote approval and confirmed execution review are fixture facts; both
// are accepted by their own routes elsewhere in this runner and in P19/P21.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { PDFDocument, StandardFonts } from "pdf-lib";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function syntheticPdf(text) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  page.drawText(text, { x: 72, y: 700, size: 12, font: await pdf.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

// Loopback BlueNotary double. Requires the per-run synthetic bearer key, records
// what it received (hashes only), and returns an executed artifact derived from
// the submitted bytes.
export async function startSyntheticBlueNotary() {
  const apiKey = `synthetic-${randomUUID()}`;
  const webhookSecret = `synthetic-${randomUUID()}`;
  const state = { sessions: new Map(), requests: [], unauthorized: 0 };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${apiKey}`) { state.unauthorized++; return send(401, { error: "unauthorized" }); }
    const path = new URL(req.url, "http://127.0.0.1").pathname.replace(/^\/api\/integrationsv2/, "");
    state.requests.push(`${req.method} ${path.replace(/SIMBN-[0-9a-f-]+/, ":id")}`);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    if (req.method === "POST" && path === "/notarizations") {
      const id = `SIMBN-${randomUUID()}`;
      state.sessions.set(id, { notarization_id: body.notarization_id, documents: [] });
      return send(200, { id, status: "DRAFT" });
    }
    const match = path.match(/^\/notarizations\/(SIMBN-[0-9a-f-]+)(\/documents|\/signed_documents)?$/);
    const session = match && state.sessions.get(match[1]);
    if (!session) return send(404, { error: "not found" });
    if (req.method === "POST" && match[2] === "/documents") {
      for (const doc of body.documents ?? []) {
        const bytes = Buffer.from(doc.base64_content ?? "", "base64");
        session.documents.push({ name: doc.document_name ?? doc.name, sourceSha256: sha256(bytes) });
      }
      return send(200, { success: true });
    }
    if (req.method === "GET" && match[2] === "/signed_documents") {
      const executed = await Promise.all(session.documents.map(async doc => {
        const bytes = await syntheticPdf(`SYNTHETIC EXECUTED RON ARTIFACT - NOT A LEGAL DOCUMENT - source ${doc.sourceSha256}`);
        session.executedSha256 = sha256(bytes);
        return { document_name: doc.name, base64_content: bytes.toString("base64"), content_type: "application/pdf" };
      }));
      return send(200, executed);
    }
    if (req.method === "GET" && !match[2]) return send(200, { id: match[1], status: "IN_PROGRESS" });
    return send(405, { error: "unsupported" });
  });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/integrationsv2`;
  return {
    environment: { BLUENOTARY_BASE_URL: baseUrl, BLUENOTARY_API_KEY: apiKey, BLUENOTARY_WEBHOOK_SECRET: webhookSecret },
    webhookSecret, state, close: () => new Promise(resolve => server.close(resolve)),
  };
}

export async function exerciseRonJourney({ browser, origin, admin, credentials, accountIds, evidence, users, provider }) {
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
  const step = name => { evidence.ronStage = name; };
  const ron = { provider: "SYNTHETIC_LOOPBACK_BLUENOTARY", settlement: "SYNTHETIC_WISE_EVIDENCE", checks: [] };
  evidence.ronJourney = ron;
  const pass = id => ron.checks.push(id);

  try {
    step("provision");
    assert.match(provider.environment.BLUENOTARY_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\//, "provider must be loopback");
    for (const bucket of ["documents", "deal-documents"]) {
      const created = await admin.storage.createBucket(bucket, { public: false });
      assert.ok(!created.error || /exist/i.test(created.error.message), `bucket ${bucket}`);
    }
    const clientLogin = { email: `ron-client.${randomUUID()}@example.invalid`, password: randomUUID() };
    const createdClient = await admin.auth.admin.createUser({ ...clientLogin, email_confirm: true, app_metadata: { role: "client" } });
    assert.ok(createdClient.data.user?.id);
    users.push(createdClient.data.user.id);
    const founderId = accountIds.get("release-founder");
    assert.ok(founderId, "release founder account");

    const matterId = randomUUID();
    const reference = `SIM-RON-${matterId.slice(0, 8)}`;
    const now = new Date().toISOString();
    const inserted = await admin.from("deals").insert({
      id: matterId, deal_id: reference, wise_reference: reference, email: clientLogin.email, client_name: "Synthetic RON Signer",
      document_type: "Affidavit", origin_state: "Florida", destination_country: "United States", apostille_required: false,
      status: "intake_received", payment_status: "unpaid", payment_confirmed: false, amount_due: 100, amount_paid: 0, currency: "USD",
      payment_link: "https://wise.com/pay/synthetic-acceptance-only",
      execution_truth: {
        version: 1, notarization_requirement: "required", authentication_requirement: "not_required", execution_method: "ron",
        notarial_act: "acknowledgment", signer_location: "FL", notary_jurisdiction: "FL", ron_kba_status: "required",
        ron_credential_analysis_status: "required", receiving_authority_ron_acceptance: "accepted", wet_ink_requirement: "not_required",
        original_requirement: "not_required", review_confirmed_by: founderId, review_confirmed_at: now,
      },
    });
    assert.equal(inserted.error, null, inserted.error?.message);
    const quoted = await admin.from("deals").update({
      quote_approved_at: now, quote_review_required: false, pricing_version: "ACCEPTANCE", quote_breakdown: [{ category: "base", amount: 100 }],
      original_total: 100, eligible_subtotal: 100, non_discountable_total: 0, discount_amount: 0, final_total: 100,
    }).eq("id", matterId);
    assert.equal(quoted.error, null, quoted.error?.message);
    for (const state of ["under_review", "quoted", "awaiting_payment"]) {
      const moved = await admin.from("deals").update({ status: state, deal_status: state }).eq("id", matterId);
      assert.equal(moved.error, null, moved.error?.message);
    }
    const matter = async columns => (await admin.from("deals").select(columns).eq("id", matterId).single()).data;
    ron.matter = reference;

    const founder = await signIn(credentials.get("release-founder"));
    const client = await signIn(clientLogin);
    const otherClient = await signIn(credentials.get("client"));
    const anonymous = await signIn(null);

    step("client-upload");
    const source = await syntheticPdf("SYNTHETIC RON SOURCE DOCUMENT - NOT A LEGAL DOCUMENT");
    const upload = await client.request.post(origin + `/api/portal/me/upload?deal_id=${matterId}`, {
      headers: { origin }, maxRedirects: 0,
      multipart: { file: { name: "affidavit.pdf", mimeType: "application/pdf", buffer: source }, label: "Synthetic affidavit" },
    });
    const uploaded = await json(upload, "client upload");
    const file = (await admin.from("files").select("id,structural_status").eq("id", uploaded.document_id).single()).data;
    assert.equal(file.structural_status, "READY", "source preflight");
    pass("CLIENT_UPLOAD");

    step("payment-clearance");
    const createSession = () => post(founder, "/api/dashboard/ron/sessions", { matter_id: matterId });
    const unpaid = await createSession();
    assert.equal(unpaid.status(), 403, `no provider session before settlement (got ${unpaid.status()})`);
    assert.match(String((await unpaid.json()).error), /PAYMENT/);
    assert.equal((await post(founder, `/api/deals/${matterId}/schedule`, {})).status(), 402, "no scheduling before settlement");
    assert.equal(provider.state.requests.length, 0, "no provider call before settlement");
    const handoff = randomUUID();
    const ledger = await admin.from("matter_evidence_ledger").insert({
      id: handoff, matter_id: matterId, event_type: "WISE_PAYMENT_HANDOFF_OPENED", domain: "payment", actor_type: "client",
      actor_id: createdClient.data.user.id, source: "portal-wise-payment-ritual",
      metadata: { amountDue: 100, currency: "USD", wiseReference: reference, paymentUrlFingerprint: sha256("https://wise.com/pay/synthetic-acceptance-only") },
    });
    assert.equal(ledger.error, null, ledger.error?.message);
    const attempt = await admin.rpc("begin_wise_payment_attempt", { p_deal_id: matterId, p_handoff_id: handoff, p_actor_id: createdClient.data.user.id });
    assert.equal(attempt.error, null, attempt.error?.message);
    // Canonical provider-verification RPC with synthetic evidence (as in the commercial stage):
    // it records Wise provider settlement evidence, which execution requires. Replayed once.
    const settlement = {
      p_deal_id: matterId, p_payment_reference: reference, p_provider_resource_id: randomUUID(), p_gross_amount: 100, p_net_amount: 100,
      p_fee_amount: 0, p_currency: "USD", p_settled_at: new Date().toISOString(), p_evidence_locator: "acceptance:synthetic-ron-settlement",
      p_actor: "isolated-acceptance",
    };
    for (let replay = 0; replay < 2; replay++) {
      const confirmed = await admin.rpc("confirm_wise_payment_from_provider_notification", settlement);
      assert.equal(confirmed.error, null, confirmed.error?.message);
    }
    assert.equal((await matter("payment_confirmed")).payment_confirmed, true);
    pass("PAYMENT_CLEARANCE_GATE");

    step("scheduling");
    assert.equal((await post(client, `/api/deals/${matterId}/schedule`, {})).status(), 403, "client cannot schedule");
    await json(await post(founder, `/api/deals/${matterId}/schedule`, { scheduled_at: new Date(Date.now() + 86_400_000).toISOString() }), "schedule");
    assert.equal((await matter("status")).status, "scheduled");
    pass("SCHEDULING");

    step("provider-session");
    assert.equal((await post(client, "/api/dashboard/ron/sessions", { matter_id: matterId })).status() >= 400, true, "client cannot create a provider session");
    const incomplete = await createSession();
    assert.equal(incomplete.status(), 403, `signer contact required (got ${incomplete.status()})`);
    assert.equal((await incomplete.json()).error, "SIGNER_DATA_INCOMPLETE");
    assert.equal(provider.state.requests.length, 0, "no provider call while signer data is incomplete");
    const contact = await admin.from("deals").update({ phone: "+1 555 0100" }).eq("id", matterId);
    assert.equal(contact.error, null, contact.error?.message);
    const created = await json(await createSession(), "create RON session");
    const sessionId = created.session.id;
    const replay = await json(await createSession(), "replay RON session");
    assert.equal(replay.duplicate, true);
    assert.equal(replay.session.id, sessionId);
    assert.equal(provider.state.requests.filter(r => r === "POST /notarizations").length, 1, "exactly one provider session");
    const session = async columns => (await admin.from("ron_sessions").select(columns).eq("id", sessionId).single()).data;
    const { notarization_id: notarizationId, bn_session_id: bnSessionId } = await session("notarization_id,bn_session_id");
    pass("PROVIDER_SESSION_ONCE");

    step("client-visibility");
    const portal = await json(await get(client, "/api/portal/me/ron"), "client RON status");
    assert.ok(portal.ron_session, "client sees its RON session");
    const portalText = JSON.stringify(portal);
    for (const secret of [bnSessionId, provider.webhookSecret, provider.environment.BLUENOTARY_API_KEY]) assert.ok(!portalText.includes(secret), "no provider secret or raw id in portal");
    assert.doesNotMatch(portalText, /base64|raw_session|signing_url_encrypted/);
    const other = await json(await get(otherClient, "/api/portal/me/ron"), "other client RON status");
    assert.ok(!JSON.stringify(other).includes(sessionId), "other client cannot see this session");
    assert.equal((await get(anonymous, "/api/portal/me/ron")).status(), 401);
    pass("CLIENT_PROJECTION_ISOLATED");

    step("document-submission");
    const ronDocuments = (await admin.from("ron_documents").select("id,storage_bucket,document_id").eq("ron_session_id", sessionId)).data;
    assert.equal(ronDocuments.length, 1, "Matter document seeded once");
    assert.equal(ronDocuments[0].storage_bucket, "documents", "portal upload bucket resolved");
    await json(await post(founder, `/api/dashboard/ron/sessions/${sessionId}/documents`, { document_id: ronDocuments[0].id }), "submit document to provider");
    const submitted = (await admin.from("ron_documents").select("submitted_sha256,uploaded_to_bluenotary").eq("id", ronDocuments[0].id).single()).data;
    assert.equal(submitted.submitted_sha256, sha256(source), "submitted bytes are the client's bytes");
    assert.equal(submitted.uploaded_to_bluenotary, true);
    pass("SOURCE_CUSTODY");

    step("provider-webhooks");
    const webhook = (payload, secret = provider.webhookSecret) => anonymous.request.post(origin + "/api/webhooks/bluenotary", {
      headers: { authorization: `Bearer ${secret}` }, data: { notarization_id: notarizationId, bn_session_id: bnSessionId, ...payload }, maxRedirects: 0,
    });
    assert.equal((await webhook({ event_type: "session_completed", event_id: randomUUID() }, "wrong")).status(), 401, "unsigned webhook rejected");
    for (const event_type of ["open_call_accepted", "session_started", "photo_id_passed", "kba_succeeded"]) {
      await json(await webhook({ event_type, event_id: randomUUID() }), `webhook ${event_type}`);
    }
    const executionStatus = (await matter("status")).status;
    if (executionStatus !== "in_execution") {
      const review = await admin.from("ron_audit_events").select("metadata").eq("ron_session_id", sessionId)
        .eq("event_type", "MATTER_EXECUTION_TRANSITION_REVIEW_REQUIRED").order("created_at", { ascending: false }).limit(1).maybeSingle();
      assert.fail(`provider start advances the scheduled Matter (status ${executionStatus}; review: ${review.data?.metadata?.reason ?? "none"})`);
    }
    const completedEvent = { event_type: "session_completed", event_id: randomUUID() };
    await json(await webhook(completedEvent), "webhook session_completed");
    const duplicateEvent = await json(await webhook(completedEvent), "replayed webhook");
    assert.equal(duplicateEvent.duplicate, true, "replayed provider event is idempotent");
    const afterProvider = await session("ron_lifecycle_state,completed_at");
    assert.notEqual(afterProvider.ron_lifecycle_state, "COMPLETED", "provider completion is not Milano completion");
    assert.equal(afterProvider.completed_at, null);
    const executedDocs = (await admin.from("ron_documents").select("id,executed_sha256,executed_document_version_id,custody_ledger_hash")
      .eq("ron_session_id", sessionId).not("executed_sha256", "is", null)).data;
    assert.equal(executedDocs.length, 1, "executed artifact captured once");
    const executed = executedDocs[0];
    assert.equal(executed.executed_sha256, provider.state.sessions.get(bnSessionId).executedSha256, "captured bytes match the provider artifact");
    assert.ok(executed.custody_ledger_hash, "executed artifact linked to custody");
    pass("PROVIDER_EVIDENCE_NOT_AUTHORITATIVE");
    pass("EXECUTED_CAPTURE_CUSTODY");

    step("statutory-evidence");
    const signer = (await admin.from("ron_signers").select("id").eq("ron_session_id", sessionId).single()).data;
    const executedAt = new Date(Date.now() - 60_000).toISOString();
    const evidencePath = `/api/dashboard/ron/sessions/${sessionId}/evidence`;
    const verifyPath = `/api/dashboard/ron/sessions/${sessionId}/evidence/verify`;
    const early = await post(founder, verifyPath, { action: "complete" });
    assert.equal(early.status(), 409, "completion refused before evidence");
    const evidenceBody = {
      session: {
        notary_name: "Synthetic Notary", notary_commission_number: "SIM-COMMISSION", notary_commission_jurisdiction: "FL",
        notary_commission_expires_on: "2030-01-01", notarial_act_type: "acknowledgment", notarial_act_count: 1,
        certificate_completion_reference: "acceptance:certificate", electronic_signature_reference: "acceptance:signature",
        electronic_seal_reference: "acceptance:seal", witness_requirement: "not_required", execution_completed_at: executedAt,
        journal_reference: "acceptance:journal", av_recording_reference: "acceptance:recording", provider_evidence_references: ["acceptance:provider"],
      },
      signers: [{
        id: signer.id, signer_reference: "acceptance:signer", signer_location_jurisdiction: "US-FL", signer_location_evidence_reference: "acceptance:location",
        identity_proofing_result: "passed", identity_proofing_reference: "acceptance:identity", credential_analysis_result: "passed",
        credential_analysis_reference: "acceptance:credential", kba_result: "passed", kba_reference: "acceptance:kba",
        awareness_willingness_confirmed_at: executedAt, awareness_willingness_reference: "acceptance:awareness",
      }],
    };
    const unexplained = await post(founder, evidencePath, evidenceBody);
    assert.equal(unexplained.status(), 422, `overwriting recorded evidence needs a reason (got ${unexplained.status()})`);
    await json(await post(founder, evidencePath, { ...evidenceBody, reason: "Operator recorded the provider journal and session evidence after review" }), "record statutory evidence fields");
    await json(await post(founder, verifyPath, { action: "verify" }), "verify evidence");
    assert.equal((await post(client, verifyPath, { action: "complete" })).status() >= 400, true, "client cannot complete");
    const qaPath = "/api/dashboard/execution-qa";
    const qa = await json(await post(founder, qaPath, { deal_id: matterId, checklist_type: "RON_QA" }), "open RON QA");
    await json(await post(founder, `${qaPath}/${matterId}/pass`), "pass RON QA");
    await json(await post(founder, evidencePath, { session: { qc_status: "passed", qc_review_reference: qa.id }, reason: "Execution QA passed by an administrator" }), "record QC");
    const statutoryBody = {
      provider_reference: bnSessionId, provider_evidence_reference: "acceptance:provider", notary_identity_reference: "acceptance:notary",
      commission_reference: "acceptance:commission", commission_jurisdiction: "FL", commission_expires_at: "2030-01-01T00:00:00Z", act_count: 1,
      qc_status: "PASSED", notarial_act: "acknowledgment", executed_at: executedAt, certificate_reference: "acceptance:certificate",
      seal_signature_reference: "acceptance:seal", journal_reference: "acceptance:journal", recording_reference: "acceptance:recording",
      recording_retention_reference: "acceptance:retention", recording_retained_until: new Date(Date.parse(executedAt) + (10 * 365 + 4) * 86_400_000).toISOString(), custody_reference: executed.custody_ledger_hash,
      qc_reference: qa.id, signed_document_ids: [executed.id],
      signers: [{ signer_id: signer.id, location_reference: "acceptance:location", identity_proofing: { status: "VERIFIED", reference: "acceptance:identity" },
        credential_analysis: { status: "VERIFIED", reference: "acceptance:credential" }, kba: { status: "VERIFIED", reference: "acceptance:kba" },
        awareness: { status: "VERIFIED", reference: "acceptance:awareness" }, willingness: { status: "VERIFIED", reference: "acceptance:willingness" },
        oath: { status: "NOT_REQUIRED", basis_reference: "acceptance:acknowledgment" } }],
      witness_applicability: { status: "NOT_REQUIRED", basis_reference: "acceptance:witness-review" }, witnesses: [],
    };
    const statutoryPath = `/api/dashboard/ron/sessions/${sessionId}/statutory-evidence`;
    const appendRequest = { evidence: statutoryBody, expected_evidence_id: null, idempotency_key: randomUUID(), reason: "Synthetic acceptance statutory evidence review" };
    assert.equal((await post(client, statutoryPath, appendRequest)).status(), 403, "client cannot append statutory evidence");
    const appended = await json(await post(founder, statutoryPath, appendRequest), "append statutory evidence");
    const appendedAgain = await json(await post(founder, statutoryPath, appendRequest), "replay statutory evidence");
    assert.equal(appendedAgain.evidence_id, appended.evidence_id, "statutory append is idempotent");
    await json(await post(founder, verifyPath, { action: "complete" }), "Milano completion");
    const completed = await session("ron_lifecycle_state,completed_at,retention_rule");
    assert.equal(completed.ron_lifecycle_state, "COMPLETED");
    assert.equal(completed.retention_rule, "FL_RON_10Y");
    const frozen = await post(founder, evidencePath, { session: { journal_reference: "acceptance:overwrite" }, reason: "attempted overwrite after completion" });
    assert.equal(frozen.status(), 409, "completed evidence is frozen");
    pass("STATUTORY_EVIDENCE");
    pass("OPERATOR_REVIEW_AND_COMPLETION");

    step("recording-authorization");
    const recordsPath = "/api/dashboard/ron/records-requests";
    const recordsRequest = { matter_id: matterId, ron_session_id: sessionId, requester_name: "Synthetic Requester", request_basis: "Synthetic signer request for the AV recording", record_category: "AV_RECORDING" };
    assert.equal((await post(client, recordsPath, recordsRequest)).status() >= 400, true, "client cannot open a records request");
    assert.equal((await post(founder, recordsPath, { ...recordsRequest, matter_id: randomUUID() })).status() >= 400, true, "cross-Matter records request refused");
    const opened = await json(await post(founder, recordsPath, recordsRequest), "open records request");
    const decide = data => post(founder, `${recordsPath}/${opened.request_id}`, data);
    assert.equal((await decide({ action: "release", reason: "premature" })).status(), 409, "no release before verification and decision");
    await json(await decide({ action: "verify_requester", state: "verified", evidence_ref: "acceptance:requester-id", reason: "identity matched" }), "verify requester");
    await json(await decide({ action: "decide", decision: "approved", reason: "Signer entitled to the recording" }), "approve records request");
    await json(await decide({ action: "set_redaction", redaction_status: "not_required", reason: "Signer's own session" }), "redaction review");
    assert.equal((await decide({ action: "release", release_document_version_id: randomUUID() })).status(), 409, "release needs an exact Matter version");
    await json(await decide({ action: "release", release_document_version_id: executed.executed_document_version_id }), "release recording access");
    assert.equal((await decide({ action: "release", release_document_version_id: executed.executed_document_version_id })).status(), 409, "recording access released once");
    pass("RECORDING_AUTHORIZATION");

    step("governed-release");
    const custodyPath = `/api/dashboard/custody/${matterId}`;
    const finalBytes = await syntheticPdf("SYNTHETIC FINAL PACKET - NOT A LEGAL DOCUMENT");
    const finalUpload = await founder.request.post(origin + custodyPath, {
      headers: { origin }, maxRedirects: 0,
      multipart: { file: { name: "final-packet.pdf", mimeType: "application/pdf", buffer: finalBytes }, stage: "final_packet", request_id: randomUUID(), parent_id: executed.executed_document_version_id },
    });
    const finalVersion = (await json(finalUpload, "upload final packet")).version_id;
    const approve = (id, hash) => founder.request.post(origin + custodyPath, { headers: { origin }, maxRedirects: 0,
      data: { action: "approve", version_id: id, expected_sha256: hash, reason: "Synthetic acceptance exact-version founder review" } });
    assert.equal((await approve(finalVersion, "0".repeat(64))).status(), 409, "approval bound to exact bytes");
    await json(await approve(executed.executed_document_version_id, executed.executed_sha256), "approve executed version");
    await json(await approve(finalVersion, sha256(finalBytes)), "approve final packet");
    const release = () => post(founder, `/api/deals/${matterId}/release`, {});
    assert.equal((await post(client, `/api/deals/${matterId}/release`, {})).status(), 403, "client cannot release");
    const firstRelease = await json(await release(), "governed release");
    const secondRelease = await release();
    assert.ok(secondRelease.status() < 500, "duplicate release is handled");
    const releaseEvents = await admin.from("custody_ledger").select("id").eq("deal_id", matterId).eq("event", "DOC_RELEASE_CONFIRMED");
    assert.equal(releaseEvents.data.length, 1, "exactly one release confirmation");
    ron.releaseReceipt = typeof firstRelease.hash === "string" || typeof firstRelease.receipt?.hash === "string";
    pass("GOVERNED_RELEASE_ONCE");

    step("client-delivery");
    const documents = await json(await get(client, `/api/portal/me/documents?deal_id=${matterId}`), "client documents");
    assert.ok(JSON.stringify(documents).includes(finalVersion), "released final packet listed for the client");
    const download = await get(client, `/api/portal/me/documents?deal_id=${matterId}&version_id=${finalVersion}`);
    assert.equal(download.status(), 200, "client downloads the released packet");
    assert.equal(sha256(await download.body()), sha256(finalBytes), "delivered bytes match the approved version");
    const foreign = await get(otherClient, `/api/portal/me/documents?deal_id=${matterId}&version_id=${finalVersion}`);
    assert.ok(foreign.status() >= 400, "another client cannot download the packet");
    pass("CLIENT_DELIVERY");

    step("rendered-workspaces");
    const operatorPage = await founder.newPage();
    await operatorPage.goto(origin + `/dashboard/ron/${sessionId}`, { waitUntil: "domcontentloaded", timeout: 90_000 });
    assert.equal(new URL(operatorPage.url()).pathname, `/dashboard/ron/${sessionId}`);
    await operatorPage.getByText(/COMPLETED/i).first().waitFor({ timeout: 60_000 });
    const clientPage = await client.newPage();
    await clientPage.goto(origin + "/portal/ron", { waitUntil: "domcontentloaded", timeout: 90_000 });
    assert.equal(new URL(clientPage.url()).pathname, "/portal/ron");
    const clientHtml = await clientPage.content();
    for (const secret of [bnSessionId, provider.webhookSecret]) assert.ok(!clientHtml.includes(secret), "client page leaks no provider secret");
    pass("RENDERED_WORKSPACES");

    ron.providerRequests = [...new Set(provider.state.requests)].sort();
    ron.providerUnauthorized = provider.state.unauthorized;
    assert.equal(provider.state.unauthorized, 0);
    ron.result = "PASS";
  } catch (error) {
    // Stage-authored assertion labels and status codes only; never request bodies or cookies.
    if (error?.code === "ERR_ASSERTION") ron.failure = String(error.message).split("\n")[0].slice(0, 300);
    throw error;
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
  }
}
