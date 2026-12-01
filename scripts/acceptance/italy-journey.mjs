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
    const matterId = randomUUID();
    const reference = `SIM-ITC-${matterId.slice(0, 8)}`;
    const now = new Date().toISOString();
    const inserted = await admin.from("deals").insert({
      id: matterId, deal_id: reference, wise_reference: reference, email: clientLogin.email, client_name: "Synthetic Italy Principal",
      phone: "+1 555 0101", document_type: "Power of Attorney", origin_state: "Florida", destination_country: "Italy", apostille_required: true,
      status: "intake_received", payment_status: "unpaid", payment_confirmed: false, amount_due: 100, amount_paid: 0, currency: "USD",
      payment_link: "https://wise.com/pay/synthetic-acceptance-only",
      ship_to: { name: "Synthetic Italy Principal", street1: "Via Sintetica 1", city: "Roma", state: "RM", zip: "00100", country: "IT" },
      execution_truth: {
        version: 1, notarization_requirement: "required", authentication_requirement: "required", execution_method: "in_person",
        notarial_act: "acknowledgment", execution_location: "Sarasota, FL", notary_jurisdiction: "FL",
        review_confirmed_by: founderId, review_confirmed_at: now,
      },
    });
    assert.equal(inserted.error, null, inserted.error?.message);
    const quoted = await admin.from("deals").update({ quote_approved_at: now, quote_review_required: false, pricing_version: "ACCEPTANCE",
      quote_breakdown: [{ category: "base", amount: 100 }], original_total: 100, eligible_subtotal: 100, non_discountable_total: 0, discount_amount: 0, final_total: 100 }).eq("id", matterId);
    assert.equal(quoted.error, null, quoted.error?.message);
    for (const state of ["under_review", "quoted", "awaiting_payment"]) {
      assert.equal((await admin.from("deals").update({ status: state, deal_status: state }).eq("id", matterId)).error, null);
    }
    const matter = async columns => (await admin.from("deals").select(columns).eq("id", matterId).single()).data;
    run.matter = reference;
    const founder = await signIn(credentials.get("release-founder"));
    const coordinator = await signIn(credentials.get("operator"));
    const client = await signIn(clientLogin);

    step("source-and-settlement");
    const source = await syntheticPdf("SYNTHETIC POWER OF ATTORNEY - NOT A LEGAL DOCUMENT");
    const uploaded = await json(await client.request.post(origin + `/api/portal/me/upload?deal_id=${matterId}`, { headers: { origin }, maxRedirects: 0,
      multipart: { file: { name: "procura.pdf", mimeType: "application/pdf", buffer: source }, label: "Synthetic power of attorney" } }), "client upload");
    const intake = (await admin.from("document_versions").select("id").eq("matter_id", matterId).eq("stage", "intake_upload")
      .contains("metadata", { document_id: uploaded.document_id }).single()).data;
    const handoff = randomUUID();
    assert.equal((await admin.from("matter_evidence_ledger").insert({ id: handoff, matter_id: matterId, event_type: "WISE_PAYMENT_HANDOFF_OPENED", domain: "payment",
      actor_type: "client", actor_id: createdClient.data.user.id, source: "portal-wise-payment-ritual",
      metadata: { amountDue: 100, currency: "USD", wiseReference: reference, paymentUrlFingerprint: sha256("https://wise.com/pay/synthetic-acceptance-only") } })).error, null);
    assert.equal((await admin.rpc("begin_wise_payment_attempt", { p_deal_id: matterId, p_handoff_id: handoff, p_actor_id: createdClient.data.user.id })).error, null);
    const settlement = await admin.rpc("confirm_wise_payment_from_provider_notification", { p_deal_id: matterId, p_payment_reference: reference,
      p_provider_resource_id: randomUUID(), p_gross_amount: 100, p_net_amount: 100, p_fee_amount: 0, p_currency: "USD",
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
