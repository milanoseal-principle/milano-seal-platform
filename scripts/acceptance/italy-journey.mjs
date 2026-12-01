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
    environment: { SHIPPO_BASE_URL: `http://127.0.0.1:${server.address().port}`, SHIPPO_API_KEY: token, SHIPPO_WEBHOOK_SECRET: webhookSecret, SHIPPO_MODE: "test" },
    webhookSecret, state, close: () => new Promise(resolve => server.close(resolve)),
  };
}

export async function exerciseItalyJourney({ browser, origin, admin, credentials, accountIds, evidence, users, shippo }) {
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
    const token = await anonymous.request.get(origin + "/api/intake/idempotency");
    assert.ok(token.ok(), `intake token → ${token.status()}`);
    const intakeData = { name: "Synthetic Italy Principal", email: clientLogin.email, document_type: "Power of Attorney", country: "Italy" };
    const intakeResponse = await anonymous.request.post(origin + "/api/intake", { data: intakeData, timeout: 90_000 });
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
      execution_truth: { notarization_requirement: "required", authentication_requirement: "required", execution_method: "in_person",
        notarial_act: "acknowledgment", signer_location: "Sarasota, Florida", execution_location: "Sarasota, Florida", notary_jurisdiction: "FL" },
      review: { ...facts, witness_count: 0, document_reviewed: true, signer_reviewed: true, witness_reviewed: true, eligibility_reviewed: true,
        reason: "Synthetic Italy-bound power of attorney document and signer review" },
    };
    const reviewPath = `/api/dashboard/matters/${matterId}/execution-review`;
    assert.equal((await post(client, reviewPath, reviewBody)).status(), 403, "client cannot confirm execution review");
    await json(await post(coordinator, reviewPath, reviewBody), "execution review");
    const { execution_truth } = await matter("execution_truth");
    const quoted = await post(coordinator, `/api/deals/${matterId}/quote`, { ...facts, execution_truth });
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
    const payable = await matter("amount_due,final_total,wise_reference,deal_id,payment_link,currency");
    const due = Number(payable.amount_due);
    const wiseReference = payable.wise_reference ?? payable.deal_id;
    run.settlementBasis = { amount_due: due, final_total: Number(payable.final_total), has_payment_link: Boolean(payable.payment_link) };
    const handoff = randomUUID();
    assert.equal((await admin.from("matter_evidence_ledger").insert({ id: handoff, matter_id: matterId, event_type: "WISE_PAYMENT_HANDOFF_OPENED", domain: "payment",
      actor_type: "client", actor_id: createdClient.data.user.id, source: "portal-wise-payment-ritual",
      metadata: { amountDue: due, currency: payable.currency ?? "USD", wiseReference, paymentUrlFingerprint: sha256(payable.payment_link ?? "") } })).error, null);
    const begun = await admin.rpc("begin_wise_payment_attempt", { p_deal_id: matterId, p_handoff_id: handoff, p_actor_id: createdClient.data.user.id });
    assert.equal(begun.error, null, `begin payment attempt: ${begun.error?.message}`);
    const settlement = await admin.rpc("confirm_wise_payment_from_provider_notification", { p_deal_id: matterId, p_payment_reference: wiseReference,
      p_provider_resource_id: randomUUID(), p_gross_amount: due, p_net_amount: due, p_fee_amount: 0, p_currency: payable.currency ?? "USD",
      p_settled_at: new Date().toISOString(), p_evidence_locator: "acceptance:synthetic-italy-settlement", p_actor: "isolated-acceptance" });
    assert.equal(settlement.error, null, settlement.error?.message);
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

    run.result = "PASS_PARTIAL";
  } catch (error) {
    if (error?.code === "ERR_ASSERTION") run.failure = String(error.message).split("\n")[0].slice(0, 300);
    throw error;
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
  }
}
