// Italy corridor, in-person execution through governed Florida apostille, release, international
// courier, delivery and closure, on the disposable stack through real routes and sessions.
// Synthetic and labeled: Wise settlement evidence (canonical RPC), the Florida authority review and
// fee recorded through the operator route in a disposable database, codice fiscale values built
// from the published algorithm, and the carrier (loopback Shippo double). Nothing reaches a real
// authority, carrier or payment provider.
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { PDFDocument, StandardFonts } from "pdf-lib";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
async function syntheticPdf(text) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]).drawText(text, { x: 72, y: 700, size: 12, font: await pdf.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
const ODD = { 0: 1, 1: 0, 2: 5, 3: 7, 4: 9, 5: 13, 6: 15, 7: 17, 8: 19, 9: 21, A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21, K: 2, L: 4, M: 18,
  N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14, U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23 };
const syntheticCodiceFiscale = first15 => {
  let sum = 0;
  for (let i = 0; i < 15; i++) sum += i % 2 === 0 ? ODD[first15[i]] : /[0-9]/.test(first15[i]) ? Number(first15[i]) : first15.charCodeAt(i) - 65;
  return first15 + String.fromCharCode(65 + (sum % 26));
};

// Loopback Shippo double: per-run token, approved-carrier rates, label purchase, tracking registration.
export async function startSyntheticShippo() {
  const token = `synthetic-${randomUUID()}`;
  const webhookSecret = `synthetic-${randomUUID()}`;
  const state = { requests: [], unauthorized: 0, shipments: new Map(), transactions: [] };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `ShippoToken ${token}`) { state.unauthorized++; return send(401, { detail: "unauthorized" }); }
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    state.requests.push(`${req.method} ${path.replace(/[0-9a-f-]{36}/g, ":id")}`);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    if (req.method === "POST" && path === "/customs/items/") return send(201, { object_id: randomUUID() });
    if (req.method === "POST" && path === "/customs/declarations/") return send(201, { object_id: randomUUID() });
    if (req.method === "POST" && path === "/shipments/") {
      const id = randomUUID();
      const rates = [
        { object_id: randomUUID(), provider: "DHL Express", servicelevel: { name: "Express Worldwide", token: "dhl_express_worldwide" }, amount: "64.10", currency: "USD", estimated_days: 3 },
        { object_id: randomUUID(), provider: "FedEx", servicelevel: { name: "International Priority", token: "fedex_international_priority" }, amount: "71.40", currency: "USD", estimated_days: 3 },
      ];
      state.shipments.set(id, { id, rates, address_to: body.address_to });
      return send(201, { object_id: id, status: "SUCCESS", rates });
    }
    const shipment = path.match(/^\/shipments\/([0-9a-f-]{36})\/?$/);
    if (req.method === "GET" && shipment && state.shipments.has(shipment[1])) {
      const found = state.shipments.get(shipment[1]);
      return send(200, { object_id: found.id, status: "SUCCESS", rates: found.rates });
    }
    if (req.method === "POST" && path === "/transactions/") {
      const transaction = { object_id: randomUUID(), status: "SUCCESS", tracking_number: `SYNTH${Date.now()}`, label_url: "https://example.invalid/synthetic-label.pdf",
        tracking_url_provider: "https://example.invalid/synthetic-tracking", eta: null, rate: body.rate, metadata: body.metadata };
      state.transactions.push(transaction);
      return send(201, transaction);
    }
    if (req.method === "GET" && path === "/transactions/") return send(200, { results: state.transactions, next: null });
    if (req.method === "POST" && path === "/tracks/") return send(201, { tracking_number: body.tracking_number, carrier: body.carrier });
    return send(404, { detail: "unsupported" });
  });
  server.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  return {
    environment: { SHIPPO_BASE_URL: `http://127.0.0.1:${server.address().port}`, SHIPPO_API_KEY: token, SHIPPO_WEBHOOK_SECRET: webhookSecret, SHIPPO_MODE: "test",
      // Synthetic sender address (deployment configuration in hosted environments).
      SHIPPO_DEFAULT_RETURN_STREET1: "1 Synthetic Way", SHIPPO_DEFAULT_RETURN_CITY: "Largo", SHIPPO_DEFAULT_RETURN_STATE: "FL",
      SHIPPO_DEFAULT_RETURN_ZIP: "33770", SHIPPO_DEFAULT_RETURN_PHONE: "+1 555 0100", SHIPPO_DEFAULT_RETURN_EMAIL: "returns@example.invalid",
      SHIPPO_CUSTOMS_CERTIFY_SIGNER: "Synthetic Acceptance Declarant" },
    webhookSecret, state, close: () => new Promise(resolve => server.close(resolve)),
  };
}

export async function exerciseItalyJourney({ browser, origin, admin, credentials, accountIds, evidence, users, shippo, appMode }) {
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
  const patch = (c, path, data = {}) => c.request.patch(origin + path, { headers: { origin }, data, maxRedirects: 0 });
  const get = (c, path) => c.request.get(origin + path, { maxRedirects: 0 });
  const json = async (response, label) => {
    const body = await response.json().catch(() => ({}));
    assert.ok(response.ok(), `${label} → ${response.status()} ${String(body.error ?? body.code ?? "")}`);
    return body;
  };
  const run = { checks: [], carrier: "SYNTHETIC_LOOPBACK_SHIPPO", settlement: "SYNTHETIC_WISE_EVIDENCE" };
  evidence.italyJourney = run;
  const step = name => { evidence.italyJourneyStage = name; };
  const pass = id => run.checks.push(id);

  try {
    step("provision");
    assert.match(shippo.environment.SHIPPO_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
    for (const bucket of ["documents", "deal-documents"]) {
      const created = await admin.storage.createBucket(bucket, { public: false });
      assert.ok(!created.error || /exist/i.test(created.error.message), `bucket ${bucket}`);
    }
    const clientLogin = { email: `italy-courier.${randomUUID()}@example.invalid`, password: randomUUID() };
    const createdClient = await admin.auth.admin.createUser({ ...clientLogin, email_confirm: true, app_metadata: { role: "client" } });
    users.push(createdClient.data.user.id);
    const founderId = accountIds.get("release-founder");
    const founder = await signIn(credentials.get("release-founder"));
    const coordinator = await signIn(credentials.get("operator"));
    const client = await signIn(clientLogin);
    const anonymous = await signIn(null);

    const matter = async columns => (await admin.from("deals").select(columns).eq("id", matterId).single()).data;
    step("secure-intake");
    // A signed-in returning client opens the Matter (the public limiter keys signed-in users
    // separately from the shared loopback address used by every acceptance stage).
    const token = await client.request.get(origin + "/api/intake/idempotency");
    assert.ok(token.ok(), `intake token → ${token.status()}`);
    const intakeData = { name: "Synthetic Italy Principal", email: clientLogin.email, document_type: "Power of Attorney", country: "Italy" };
    const intakeResponse = await client.request.post(origin + "/api/intake", { data: intakeData, timeout: 90_000 });
    assert.ok(intakeResponse.ok(), `secure intake → ${intakeResponse.status()}`);
    const receipt = await intakeResponse.json();
    const persisted = (await admin.from("deals").select("id,deal_id,quote_approved_at,payment_confirmed,destination_country").eq("email", clientLogin.email).single()).data;
    assert.equal(persisted.deal_id, receipt.deal_id, "one canonical Matter from intake");
    assert.equal(persisted.quote_approved_at, null);
    const matterId = persisted.id;
    const reference = persisted.deal_id;
    // Client-provided contact and delivery facts (not lifecycle state).
    assert.equal((await admin.from("deals").update({ phone: "+1 555 0101", origin_state: "Florida",
      ship_to: { name: "Synthetic Italy Principal", street1: "Via Sintetica 1", city: "Roma", state: "RM", zip: "00100", country: "IT" } }).eq("id", matterId)).error, null);
    pass("SECURE_INTAKE");

    step("execution-review-and-quote");
    const facts = { document_type: "Power of Attorney", destination_country: "Italy", origin_state: "Florida", document_count: 1, signer_count: 1 };
    const reviewBody = {
      execution_truth: { notarization_requirement: "required", authentication_requirement: "apostille", execution_method: "in_person",
        notarial_act: "acknowledgment", signer_location: "Sarasota, Florida", execution_location: "Sarasota, Florida", notary_jurisdiction: "FL" },
      review: { ...facts, witness_count: 0, document_reviewed: true, signer_reviewed: true, witness_reviewed: true, eligibility_reviewed: true,
        reason: "Synthetic Italy-bound power of attorney document and signer review" },
    };
    const reviewPath = `/api/dashboard/matters/${matterId}/execution-review`;
    assert.equal((await post(client, reviewPath, reviewBody)).status(), 403, "client cannot confirm execution review");
    await json(await post(coordinator, reviewPath, reviewBody), "execution review");
    const { execution_truth } = await matter("execution_truth");
    // Operator-confirmed route facts: a privately executed POA, received by the Rome comune.
    const quoted = await post(coordinator, `/api/deals/${matterId}/quote`, { ...facts, execution_truth, issuing_authority: "private",
      receiving_authority: "Comune di Roma", receiving_authority_uncertain: false });
    const quoteBody = await quoted.json().catch(() => ({}));
    run.quote = { status: quoted.status(), code: quoteBody.code ?? quoteBody.error ?? null, review: quoteBody.route_intelligence?.review_reasons ?? quoteBody.review_reasons ?? null };
    assert.ok(quoted.ok(), `governed quote → ${quoted.status()} ${String(quoteBody.code ?? quoteBody.error ?? "")}`);
    const priced = await matter("quote_approved_at,final_total,amount_due,invoice_retainer,invoice_balance,status");
    run.pricing = { final_total: priced.final_total, amount_due: priced.amount_due, retainer: priced.invoice_retainer, balance: priced.invoice_balance, status: priced.status };
    pass("APPROVED_QUOTE");
    run.matter = reference;

    step("source-and-settlement");
    const source = await syntheticPdf("SYNTHETIC POWER OF ATTORNEY - NOT A LEGAL DOCUMENT");
    const uploaded = await json(await client.request.post(origin + `/api/portal/me/upload?deal_id=${matterId}`, { headers: { origin }, maxRedirects: 0,
      multipart: { file: { name: "procura.pdf", mimeType: "application/pdf", buffer: source }, label: "Synthetic power of attorney" } }), "client upload");
    const intake = (await admin.from("document_versions").select("id").eq("matter_id", matterId).eq("stage", "intake_upload")
      .contains("metadata", { document_id: uploaded.document_id }).single()).data;
    // Client quote acceptance and Wise instructions exist only in the isolated development
    // configuration; a production build keeps checkout closed (a release control, not bypassed).
    const surface = "client_quote_acceptance";
    const offerPath = `/api/portal/me/policy-acceptance?surface=${surface}&deal_id=${matterId}`;
    let offer = { currency: "USD" };
    if (appMode === "production") {
      // Production builds keep approved checkout closed; the canonical instruction path issues the
      // Wise reference without client checkout acceptance.
      assert.equal((await get(client, offerPath)).status(), 404, "production build keeps checkout closed");
      run.productionCheckoutGate = "closed_as_required";
    } else {
      const termsOwner = await signIn(credentials.get("founder"));
      const draft = await json(await post(termsOwner, "/api/dashboard/policies", { action: "create_draft", policy_type: "TERMS_OF_SERVICE",
        version: `synthetic-italy-${matterId.slice(0, 8)}`, content: "Synthetic terms for disposable Italy acceptance.",
        effective_at: new Date(Date.now() - 60_000).toISOString(), required_surfaces: [surface] }), "create terms");
      await json(await post(termsOwner, "/api/dashboard/policies", { action: "activate", id: draft.id }), "activate terms");
      offer = (await json(await get(client, offerPath), "client quote offer")).data;
      await json(await post(client, "/api/portal/me/policy-acceptance", { surface, deal_id: matterId, offer }), "client accepts quote");
    }
    const quoteState = await matter("quote_approved_at");
    const pay = data => post(client, `/api/deals/${matterId}/pay`, data);
    const retainer = await json(await pay({ paymentType: "retainer", quoteVersion: quoteState.quote_approved_at }), "retainer instruction");
    const observation = "/api/portal/me/payment-observation";
    await json(await client.request.patch(origin + observation, { data: { deal_id: matterId } }), "Wise handoff");
    await json(await post(client, observation, { deal_id: matterId }), "client submission");
    const retainerEvidence = {
      p_deal_id: matterId, p_payment_reference: retainer.reference, p_provider_resource_id: randomUUID(),
      p_gross_amount: Number(retainer.amount), p_net_amount: Number(retainer.amount), p_fee_amount: 0, p_currency: retainer.currency ?? offer.currency,
      p_settled_at: new Date().toISOString(), p_evidence_locator: "acceptance:synthetic-italy-retainer", p_actor: "isolated-acceptance",
    };
    const settledRetainer = await admin.rpc("confirm_wise_payment_from_provider_notification", retainerEvidence);
    assert.equal(settledRetainer.error, null, settledRetainer.error?.message);
    assert.equal((await matter("payment_confirmed")).payment_confirmed, true);
    await json(await post(founder, `/api/deals/${matterId}/schedule`, { scheduled_at: new Date(Date.now() + 86_400_000).toISOString() }), "schedule");
    await json(await post(founder, `/api/deals/${matterId}/execute`, {}), "start execution");
    assert.equal((await matter("status")).status, "in_execution");
    pass("SETTLED_SCHEDULED_EXECUTING");

    step("executed-version");
    const custodyPath = `/api/dashboard/custody/${matterId}`;
    const upload = async (stage, parent, bytes, name, extra = {}) => (await json(await founder.request.post(origin + custodyPath, { headers: { origin }, maxRedirects: 0,
      multipart: { file: { name, mimeType: "application/pdf", buffer: bytes }, stage, request_id: randomUUID(), parent_id: parent, ...extra } }), `upload ${stage}`)).version_id;
    const approve = async (id, bytes) => json(await founder.request.post(origin + custodyPath, { headers: { origin }, maxRedirects: 0,
      data: { action: "approve", version_id: id, expected_sha256: sha256(bytes), reason: "Synthetic acceptance exact-version founder review" } }), "approve version");
    const executedBytes = await syntheticPdf("SYNTHETIC EXECUTED POWER OF ATTORNEY - NOT A LEGAL DOCUMENT");
    const executed = await upload("executed", intake.id, executedBytes, "procura-executed.pdf");
    await approve(executed, executedBytes);
    pass("EXECUTED_VERSION_APPROVED");

    step("state-authority");
    const florida = (await admin.from("state_authorities").select("id").eq("state_code", "FL").limit(1).single()).data;
    assert.ok(florida?.id, "seeded Florida authority");
    const reviewed = await json(await patch(founder, `/api/dashboard/state-authorities/${florida.id}`, {
      official_source_url: "https://dos.fl.gov/sunbiz/certification/apostille/", official_source_title: "Florida Department of State — Apostille",
      confidence: "OPERATOR_CONFIRMED", review_notes: "Disposable acceptance fixture: operator review recorded for an isolated database only.",
      next_review_at: new Date(Date.now() + 90 * 86_400_000).toISOString(), state_fee: 10,
    }), "record authority review");
    run.authorityStatus = reviewed.authority?.status;
    pass("AUTHORITY_REVIEW_RECORDED");

    step("official-form");
    const listing = await json(await get(founder, "/api/dashboard/state-authorities"), "state authorities");
    const floridaRow = (listing.authorities ?? []).find(row => row.authority?.id === florida.id);
    const asset = floridaRow?.officialForm?.asset;
    run.officialForm = { status: floridaRow?.officialForm?.status ?? null, has_asset: Boolean(asset?.id) };
    assert.ok(asset?.id && asset?.sha256, "a registered Florida form asset");
    const assetPath = `/api/dashboard/state-authorities/assets/${asset.id}`;
    assert.equal((await patch(founder, assetPath, { action: "verify", sha256: "0".repeat(64), evidence_note: "Wrong hash must be refused" })).status(), 409, "form verification is bound to the registered hash");
    await json(await patch(founder, assetPath, { action: "verify", sha256: asset.sha256, evidence_note: "Disposable acceptance: registered form hash confirmed" }), "verify official form");
    pass("OFFICIAL_FORM_VERIFIED");

    step("authority-packet");
    const packetPath = `/api/dashboard/matters/${matterId}/authority-packet`;
    const evaluated = await json(await post(founder, packetPath, { action: "evaluate", evidence_note: "Packet facts recorded from the executed version",
      authority_id: florida.id, route_type: "florida_dos_apostille", document_count: 1, government_fee_payment_method: "READY",
      return_shipment_mode: "manual_return", paper_out_not_applicable: true }), "evaluate packet");
    run.packetAfterEvaluate = { status: evaluated.packet?.packetStatus, missing: evaluated.packet?.missingItems, review: evaluated.packet?.reviewReasons, blockers: evaluated.packet?.blockers };
    assert.equal(evaluated.packet?.packetStatus, "READY_TO_ASSEMBLE", `packet ready to assemble (got ${evaluated.packet?.packetStatus})`);
    pass("PACKET_READY");

    step("packet-qa-dispatch");
    await json(await post(founder, packetPath, { action: "assemble", evidence_note: "Packet assembled from the approved executed version" }), "assemble packet");
    const qaFlags = Object.fromEntries(["document_count_confirmed", "official_form_confirmed", "authority_confirmed", "fees_confirmed",
      "payment_instrument_confirmed", "return_shipping_confirmed", "destination_confirmed", "paper_out_confirmed"].map(key => [key, true]));
    assert.equal((await post(founder, packetPath, { action: "approve_dispatch", evidence_note: "Dispatch before QA must be refused" })).status(), 409, "no dispatch approval before QA");
    await json(await post(founder, packetPath, { action: "qa", evidence_note: "Operator QA of the assembled packet", qa: qaFlags }), "packet QA");
    const dispatchReady = await json(await post(founder, packetPath, { action: "approve_dispatch", evidence_note: "Dispatch approved after QA" }), "approve dispatch");
    assert.equal(dispatchReady.packet?.packetStatus, "READY_FOR_DISPATCH");
    pass("GOVERNED_AUTHENTICATION_PACKET");

    step("authority-submission-and-return");
    const packetBytes = await syntheticPdf("SYNTHETIC APOSTILLE SUBMISSION PACKET - NOT A LEGAL DOCUMENT");
    const submitted = await upload("apostille_packet", executed, packetBytes, "apostille-packet.pdf", { submission_reference: "SIM-FL-DOS-SUBMISSION" });
    await approve(submitted, packetBytes);
    const submissionPath = `/api/dashboard/matters/${matterId}/authority-submission`;
    const submissionBody = { submission_version_id: submitted, reason: "Packet submitted to the Florida Department of State (synthetic)" };
    assert.equal((await post(client, submissionPath, submissionBody)).status(), 403, "client cannot record authority submission");
    assert.equal((await post(founder, submissionPath, { ...submissionBody, submission_version_id: executed })).status(), 409, "only an approved authority packet version counts");
    const submittedState = await json(await post(founder, submissionPath, submissionBody), "record authority submission");
    assert.equal(submittedState.status, "apostille_processing");
    assert.equal((await json(await post(founder, submissionPath, submissionBody), "replay authority submission")).duplicate, true);
    assert.equal((await matter("status")).status, "apostille_processing");
    pass("AUTHORITY_SUBMISSION");
    const apostilleBytes = await syntheticPdf("SYNTHETIC RETURNED APOSTILLE - NOT A LEGAL DOCUMENT");
    const returned = await upload("apostilled", submitted, apostilleBytes, "apostille-returned.pdf");
    await approve(returned, apostilleBytes);
    const returnedRow = (await admin.from("document_versions").select("file_hash,parent_version_id,metadata").eq("id", returned).single()).data;
    assert.equal(returnedRow.file_hash, sha256(apostilleBytes), "returned apostille stored byte-exact");
    assert.equal(returnedRow.parent_version_id, submitted, "returned artifact bound to the submitted packet");
    assert.equal(returnedRow.metadata?.authority_evidence?.destination, "Italy");
    pass("AUTHORITY_RETURN_VERIFIED");

    step("translation-of-returned-apostille");
    const authority = await json(await post(founder, "/api/dashboard/receiving-authorities", { authority_name: "Synthetic Comune di Roma (acceptance fixture)", authority_type: "comune", country: "Italy", city: "Roma" }), "receiving authority");
    const authorityId = authority.authority?.id;
    const recorded = await json(await post(founder, `/api/dashboard/receiving-authorities/${authorityId}/requirements`, {
      action: "record", requirement: "TRANSLATION", status: "REQUIRED", documentCategory: "power_of_attorney",
      detail: "Synthetic acceptance statement: Italian translation of the apostilled document.", sourceUrl: "https://example.invalid/synthetic-official-guidance",
      sourceType: "OFFICIAL_GUIDANCE", sourceTitle: "Synthetic acceptance source", reviewDueAt: new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10),
    }), "translation requirement");
    const rule = recorded.rules.find(r => r.requirement === "TRANSLATION" && !r.superseded_at);
    const jobsPath = `/api/dashboard/matters/${matterId}/translations`;
    const opened = await json(await post(founder, jobsPath, { source_version_id: returned, source_language: "en", target_language: "it", translation_type: "certified",
      requirement_basis: "RECEIVING_AUTHORITY_REQUIREMENT", requirement_rule_id: rule.id }), "open translation of the returned apostille");
    const jobPath = `/api/dashboard/translations/${opened.job_id}`;
    await json(await post(coordinator, jobPath, { action: "assign", expected_status: "REQUESTED", translator_reference: "vendor:synthetic-translator" }), "assign translator");
    const wrongLineage = await upload("translation", executed, await syntheticPdf("TRADUZIONE ERRATA - NON E UN DOCUMENTO LEGALE"), "traduzione-errata.pdf");
    assert.equal((await post(coordinator, jobPath, { action: "submit", expected_status: "ASSIGNED", translated_version_id: wrongLineage })).status(), 409, "a translation of another version is refused");
    const translationBytes = await syntheticPdf("TRADUZIONE SINTETICA DELL'APOSTILLE - NON E UN DOCUMENTO LEGALE");
    const translation = await upload("translation", returned, translationBytes, "traduzione-apostille.pdf");
    await json(await post(coordinator, jobPath, { action: "submit", expected_status: "ASSIGNED", translated_version_id: translation }), "submit translation");
    assert.equal((await post(coordinator, jobPath, { action: "qc_pass", expected_status: "ASSIGNED", reason: "Stale view" })).status(), 409, "stale QC view refused");
    assert.equal((await post(coordinator, jobPath, { action: "qc_pass", expected_status: "SUBMITTED", reason: "Self approval attempt" })).status(), 403, "submitter cannot approve its own translation");
    await json(await post(founder, jobPath, { action: "qc_pass", expected_status: "SUBMITTED", reason: "Independent QC against the returned apostille" }), "independent QC");
    const readiness = await json(await get(founder, jobsPath), "translation readiness");
    assert.equal(readiness.readiness.ready, true);
    assert.equal(readiness.jobs[0].source_sha256, sha256(apostilleBytes), "translation source is the returned apostille");
    assert.equal(readiness.jobs[0].translated_sha256, sha256(translationBytes));
    await approve(translation, translationBytes);
    pass("RETURNED_APOSTILLE_TRANSLATION_QC");

    step("identifier-lock");
    const fiscal = syntheticCodiceFiscale("SNTPRN85T10A562");
    await json(await post(coordinator, `/api/dashboard/matters/${matterId}/identifier-lock`, { identifier_type: "codice_fiscale", source_value: fiscal, final_value: fiscal,
      evidence_reference: "acceptance:tax-card", reason: "Compared the tax card with the final packet" }), "identifier lock");
    pass("IDENTIFIER_LOCK");

    step("final-packet-and-release");
    const finalBytes = await syntheticPdf("SYNTHETIC FINAL PACKET (APOSTILLED) - NOT A LEGAL DOCUMENT");
    // record_document_release releases only final packets whose parent is the approved apostille; a
    // translation-derived final packet is not releasable under the current (unchanged) release policy.
    // The QC-passed translation is associated with the final packet by reference.
    const finalApostille = await upload("final_packet", returned, finalBytes, "final-apostille.pdf", { submission_reference: `translation:${opened.job_id}` });
    await approve(finalApostille, finalBytes);
    const finalRow = (await admin.from("document_versions").select("parent_version_id,metadata").eq("id", finalApostille).single()).data;
    assert.equal(finalRow.parent_version_id, returned, "final packet derives from the returned apostille");
    assert.equal(finalRow.metadata?.submission_reference, `translation:${opened.job_id}`, "translation associated with the final packet");
    run.translationReleasePolicy = "TRANSLATION_DERIVED_FINAL_PACKET_NOT_RELEASABLE_PENDING_APPROVAL";
    step("final-financial-clearance");
    if (appMode === "production") {
      // Without client quote acceptance (approved checkout, closed in production builds) the final
      // balance cannot be issued, so release cannot be reached here; assert the control and stop.
      const refused = await pay({ paymentType: "final_balance" });
      assert.equal(refused.status(), 409, `final balance refused while checkout is closed (got ${refused.status()})`);
      run.result = "PRODUCTION_SEGMENT_PASS_FINAL_BALANCE_REQUIRES_APPROVED_CHECKOUT";
      return;
    }
    const balanceInstruction = await json(await pay({ paymentType: "final_balance" }), "final balance instruction");
    const finalEvidence = { matterId, paymentReference: balanceInstruction.reference, providerResourceId: randomUUID(), currency: balanceInstruction.currency,
      grossAmount: balanceInstruction.amount, netAmount: balanceInstruction.amount, feeAmount: 0, evidenceLocator: "acceptance:synthetic-italy-final-balance",
      settledAt: new Date().toISOString() };
    assert.equal((await post(coordinator, "/api/admin/wise/reconciliation-exceptions", finalEvidence)).status(), 403, "operator cannot settle");
    await json(await post(founder, "/api/admin/wise/reconciliation-exceptions", finalEvidence), "final balance settlement");
    const cleared = await matter("balance_payment_status,final_total,amount_paid,balance_amount_received");
    assert.equal(cleared.balance_payment_status, "paid");
    assert.equal(Math.round((Number(cleared.amount_paid) + Number(cleared.balance_amount_received)) * 100), Math.round(Number(cleared.final_total) * 100), "zero balance");
    pass("FINAL_FINANCIAL_CLEARANCE");

    const closurePath = `/api/dashboard/matters/${matterId}/closure`;
    const early = await post(founder, closurePath, { basis: "PHYSICAL_DELIVERY", reason: "Premature closure attempt before release" });
    assert.equal(early.status(), 409, "closure before release and delivery is refused");
    run.prematureClosureBlockers = (await early.json()).blockers;
    assert.equal((await post(client, `/api/deals/${matterId}/release`, {})).status(), 403, "client cannot release");
    await json(await post(founder, `/api/deals/${matterId}/release`, {}), "governed release");
    await post(founder, `/api/deals/${matterId}/release`, {});
    const releases = (await admin.from("custody_ledger").select("id").eq("deal_id", matterId).eq("event", "DOC_RELEASE_CONFIRMED")).data;
    assert.equal(releases.length, 1, "released exactly once");
    pass("GOVERNED_RELEASE");

    step("courier");
    const legsPath = `/api/deals/${matterId}/shipment-legs`;
    assert.equal((await post(client, legsPath, { leg_type: "final_international", evidence_note: "Client attempt" })).status() >= 400, true, "client cannot create shipments");
    const legCreated = await json(await post(founder, legsPath, { leg_type: "final_international", evidence_note: "Final delivery of the released packet to Italy", release_action_confirmed: true }), "create final leg");
    const legId = legCreated.leg?.id;
    assert.equal((await post(founder, legsPath, { leg_type: "final_international", evidence_note: "Duplicate final leg attempt", release_action_confirmed: true })).status(), 409, "one active final leg");
    const quote = await json(await post(founder, `${legsPath}/${legId}/rates`, { action: "quote" }), "courier rates");
    const rate = quote.rates?.[0];
    await json(await post(founder, `${legsPath}/${legId}/rates`, { action: "select", provider_shipment_ref: quote.provider_shipment_ref, selected_rate_id: rate?.rate_id }), "select rate");
    const labelResponse = await post(founder, `${legsPath}/${legId}/label`, { action: "purchase", evidence_note: "Label purchase for the released packet", operator_authorized: true, release_action_confirmed: true });
    if (!labelResponse.ok()) {
      const tx = shippo.state.transactions.at(-1);
      const probe = await admin.rpc("record_shipment_leg_label", { p_matter_id: matterId, p_leg_id: legId, p_success: true, p_transaction_id: tx?.object_id ?? null,
        p_tracking_number: tx?.tracking_number ?? null, p_evidence: { status: "SUCCESS" }, p_actor_id: accountIds.get("release-founder") });
      run.labelPersistProbe = { code: probe.error?.code ?? null, message: String(probe.error?.message ?? "").slice(0, 200) };
    }
    const label = await json(labelResponse, "label claim");
    assert.equal((await post(founder, `${legsPath}/${legId}/label`, { action: "purchase", evidence_note: "Duplicate label purchase", operator_authorized: true, release_action_confirmed: true })).status(), 409, "duplicate label refused");
    assert.equal(shippo.state.transactions.length, 1, "exactly one provider label");
    await json(await post(founder, `${legsPath}/${legId}/dispatch`, { evidence_note: "Carrier handoff recorded by the operator", release_action_confirmed: true }), "dispatch");
    const tracking = shippo.state.transactions[0].tracking_number;
    const event = (status, extra = {}) => JSON.stringify({ event: "track_updated", data: { tracking_number: tracking, carrier: "dhl_express",
      transaction: shippo.state.transactions[0].object_id, metadata: extra.metadata ?? matterId, tracking_status: { status, status_date: new Date().toISOString() } } });
    const deliver = body => anonymous.request.post(origin + "/api/courier/webhook", { headers: { "content-type": "application/json",
      "X-Shippo-Signature-HMAC-SHA256-V2": createHmac("sha256", shippo.webhookSecret).update(body).digest("hex") }, data: body, maxRedirects: 0 });
    const unsigned = await anonymous.request.post(origin + "/api/courier/webhook", { headers: { "content-type": "application/json", "X-Shippo-Signature-HMAC-SHA256-V2": "0".repeat(64) }, data: event("DELIVERED"), maxRedirects: 0 });
    assert.equal(unsigned.status(), 401, "unsigned carrier event refused");
    await json(await deliver(event("DELIVERED", { metadata: randomUUID() })), "cross-Matter event");
    assert.notEqual((await admin.from("matter_shipment_legs").select("custody_status").eq("id", legId).single()).data.custody_status, "delivered",
      "an event registered for another Matter never changes this leg");
    await json(await deliver(event("TRANSIT")), "transit event");
    const delivered = event("DELIVERED");
    await json(await deliver(delivered), "delivered event");
    await json(await deliver(delivered), "duplicate delivered event");
    const legRow = (await admin.from("matter_shipment_legs").select("custody_status,shipped_at,delivered_at").eq("id", legId).single()).data;
    assert.equal(legRow.custody_status, "delivered", `leg delivered (got ${legRow.custody_status})`);
    pass("COURIER_LABEL_DISPATCH_DELIVERY");

    step("client-confirmation");
    const otherClient = await signIn(credentials.get("client"));
    const docs = await json(await get(client, `/api/portal/me/documents?deal_id=${matterId}`), "client documents");
    const docsText = JSON.stringify(docs);
    assert.ok(docsText.includes(finalApostille), "released final document visible");
    assert.ok(!docsText.includes(translation), "unreleased translation version not exposed");
    for (const [id, bytes] of [[finalApostille, finalBytes]]) {
      const download = await get(client, `/api/portal/me/documents?deal_id=${matterId}&version_id=${id}`);
      assert.equal(download.status(), 200);
      assert.equal(sha256(await download.body()), sha256(bytes), "delivered bytes equal the approved artifact");
      assert.ok((await get(otherClient, `/api/portal/me/documents?deal_id=${matterId}&version_id=${id}`)).status() >= 400, "other client denied");
    }
    assert.ok(!docsText.includes(fiscal), "no identifier value in the portal");
    const portalTracking = await json(await get(client, `/api/portal/me/tracking?deal_id=${matterId}`), "client tracking");
    assert.equal(portalTracking.tracking?.tracking_number, tracking, "client sees its own tracking");
    assert.equal(portalTracking.tracking?.delivery_status, "delivered", "client sees delivery confirmation");
    const otherTracking = await get(otherClient, `/api/portal/me/tracking?deal_id=${matterId}`);
    assert.ok(!JSON.stringify(await otherTracking.json().catch(() => ({}))).includes(tracking), "other client cannot see this tracking");
    pass("CLIENT_PORTAL_CONFIRMATION");

    step("governed-closure");
    const readinessBefore = await json(await get(founder, closurePath), "closure readiness");
    assert.deepEqual(readinessBefore.blockers, [], `closure ready (blockers ${readinessBefore.blockers})`);
    assert.equal((await post(coordinator, closurePath, { basis: "PHYSICAL_DELIVERY", reason: "Coordinator closure attempt" })).status(), 403, "closure is founder authority");
    const closed = await json(await post(founder, closurePath, { basis: "PHYSICAL_DELIVERY", reason: "All Italy obligations evidenced; delivered" }), "governed closure");
    const replay = await json(await post(founder, closurePath, { basis: "PHYSICAL_DELIVERY", reason: "All Italy obligations evidenced; delivered" }), "closure replay");
    assert.equal(replay.duplicate, true);
    assert.equal(replay.custody_hash, closed.custody_hash);
    assert.equal((await matter("status")).status, "completed");
    const history = (await admin.from("custody_ledger").select("event").eq("deal_id", matterId)).data.map(r => r.event);
    assert.equal(history.filter(e => e === "DOC_RELEASE_CONFIRMED").length, 1, "release history preserved");
    assert.equal(history.filter(e => e === "MATTER_CLOSED").length, 1, "closed exactly once");
    pass("GOVERNED_CLOSURE");

    run.result = "PASS";
  } catch (error) {
    if (error?.code === "ERR_ASSERTION") run.failure = String(error.message).split("\n")[0].slice(0, 300);
    throw error;
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
  }
}
