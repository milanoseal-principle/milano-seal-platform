import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";

const surface = "client_quote_acceptance";
const cents = value => Math.round(Number(value) * 100);

export async function exerciseCommercialCheckout({ browser, origin, admin, matterId, credentials, evidence, namespace, sql }) {
  const contexts = [];
  async function json(response, action) {
    const body = await response.json().catch(() => ({}));
    if (!response.ok()) {
      const reasons = [body.code, body.error, ...(body.review_reasons ?? []), ...(body.remaining ?? [])]
        .filter(value => typeof value === "string" && /^[A-Z_]{3,100}$/.test(value));
      evidence.commercialFailure = { action, status: response.status(), reasons };
      throw Error(action);
    }
    return body;
  }

  const post = (session, path, data) => session.post(origin + path, {
    headers: { origin }, data, timeout: 90000, maxRedirects: 0,
  });
  async function login(label) {
    const context = await browser.newContext();
    contexts.push(context);
    assert.equal((await json(await post(context.request, "/api/auth/login", credentials.get(label)), "sign-in")).ok, true);
    return context.request;
  }
  async function matter(columns) {
    const { data, error } = await admin.from("deals").select(columns).eq("id", matterId).single();
    assert.equal(error, null);
    return data;
  }

  try {
    const founder = await login("founder");
    const releaseFounder = await login("release-founder");
    const operator = await login("operator");
    const client = await login("client");

    evidence.commercialStage = "terms";
    const { data: bucket, error: bucketError } = await admin.storage.getBucket("documents");
    if (!bucket) {
      assert.equal(Number(bucketError?.statusCode ?? bucketError?.status), 404);
      assert.equal((await admin.storage.createBucket("documents", { public: false })).error, null);
    } else {
      assert.equal(bucket.public, false);
    }
    const draft = await json(await post(founder, "/api/dashboard/policies", {
      action: "create_draft", policy_type: "TERMS_OF_SERVICE", version: `synthetic-${namespace.slice(0, 8)}`,
      content: "Synthetic terms for disposable checkout acceptance.",
      effective_at: new Date(Date.now() - 60_000).toISOString(), required_surfaces: [surface],
    }), "create terms");
    await json(await post(founder, "/api/dashboard/policies", { action: "activate", id: draft.id }), "activate terms");
    const policy = await admin.from("policy_versions").select("status,content_sha256").eq("id", draft.id).single();
    assert.equal(policy.error, null);
    assert.equal(policy.data.status, "active");
    assert.equal(policy.data.content_sha256, draft.content_sha256);

    evidence.commercialStage = "execution-review";
    const facts = {
      document_type: "affidavit", destination_country: "United States", origin_state: "Florida",
      document_count: 1, signer_count: 1,
    };
    const body = {
      execution_truth: {
        notarization_requirement: "required", authentication_requirement: "not_required", execution_method: "in_person",
        notarial_act: "jurat", signer_location: "Largo, Florida", execution_location: "Largo, Florida",
      },
      review: {
        ...facts, witness_count: 0, document_reviewed: true, signer_reviewed: true, witness_reviewed: true,
        eligibility_reviewed: true, reason: "Synthetic domestic document and signer review",
      },
    };
    const reviewPath = `/api/dashboard/matters/${matterId}/execution-review`;
    assert.equal((await post(client, reviewPath, body)).status(), 403);
    const review = await json(await post(operator, reviewPath, body), "execution review");
    assert.ok(review.evidence_id);
    const { execution_truth } = await matter("execution_truth");
    assert.ok(execution_truth.review_confirmed_by);

    evidence.commercialStage = "quote";
    await json(await post(operator, `/api/deals/${matterId}/quote`, { ...facts, execution_truth }), "canonical quote");
    const quote = await matter("quote_approved_at,final_total,invoice_retainer,invoice_balance,payment_confirmed");
    assert.ok(quote.quote_approved_at);
    assert.ok(cents(quote.final_total) > 0);
    assert.equal(cents(quote.invoice_retainer) + cents(quote.invoice_balance), cents(quote.final_total));
    assert.equal(quote.payment_confirmed, false);

    evidence.commercialStage = "acceptance";
    const offerPath = `/api/portal/me/policy-acceptance?surface=${surface}&deal_id=${matterId}`;
    const offer = (await json(await client.get(origin + offerPath), "read client quote")).data;
    assert.equal(offer.terms_id, draft.id);
    assert.equal(offer.terms_sha256, draft.content_sha256);
    const accept = () => post(client, "/api/portal/me/policy-acceptance", { surface, deal_id: matterId, offer });
    const firstAcceptance = await accept();
    assert.equal(firstAcceptance.status(), 200);
    await firstAcceptance.dispose();
    const replayed = await json(await accept(), "replay acceptance");
    const recovered = await json(await client.get(origin + offerPath), "recover acceptance");
    assert.equal(recovered.receipt.acceptance_id, replayed.data.acceptance_id);
    const receipts = await admin.from("matter_evidence_ledger").select("id", { count: "exact", head: true })
      .eq("matter_id", matterId).eq("event_type", "canonical_quote_accepted");
    assert.equal(receipts.error, null);
    assert.equal(receipts.count, 1);

    evidence.commercialStage = "retainer";
    const invoice = await json(await client.get(origin + `/api/portal/me/invoice?deal_id=${matterId}`), "read approved invoice");
    assert.equal(invoice.pricingStatus, "approved");
    assert.equal(invoice.invoice.currency, offer.currency);
    assert.equal(cents(invoice.invoice.finalTotal), offer.total_cents);
    assert.equal(cents(invoice.invoice.retainer), offer.retainer_cents);
    assert.equal(cents(invoice.invoice.balance), offer.final_balance_cents);
    const projectedFinance = async () => {
      const customer = await json(await client.get(origin + `/api/portal/me/invoice?deal_id=${matterId}`), "read projected client finance");
      const operations = await json(await operator.get(origin + `/api/deals/${matterId}`), "read projected operator finance");
      const finance = await json(await founder.get(origin + `/api/deals/${matterId}`), "read projected founder finance");
      assert.equal(customer.providerFinance, undefined);
      assert.equal(customer.invoice.providerFinance, undefined);
      assert.equal(operations.providerFinance, undefined);
      assert.ok(finance.providerFinance);
      const projection = customer.invoice.financialProjection;
      assert.equal(projection.matterId, matterId);
      assert.deepEqual(operations.financialProjection, projection);
      assert.deepEqual(finance.financialProjection, projection);
      return { projection, provider: finance.providerFinance };
    };
    const pay = () => post(client, `/api/deals/${matterId}/pay`, { paymentType: "retainer", quoteVersion: quote.quote_approved_at });
    const firstInstruction = await pay();
    assert.equal(firstInstruction.status(), 200);
    await firstInstruction.dispose();
    const instruction = await json(await pay(), "replay retainer");
    assert.equal(cents(instruction.amount), cents(quote.invoice_retainer));
    assert.equal(instruction.existing, true);
    const obligations = await admin.from("payments").select("wise_reference,payment_amount").eq("matter_id", matterId).eq("payment_type", "retainer");
    assert.equal(obligations.error, null);
    assert.deepEqual(obligations.data.map(row => [row.wise_reference, cents(row.payment_amount)]), [[instruction.reference, cents(quote.invoice_retainer)]]);
    assert.equal((await matter("payment_confirmed")).payment_confirmed, false);
    const schedulePath = `/api/deals/${matterId}/schedule`;
    const schedule = () => post(operator, schedulePath, { scheduled_at: new Date(Date.now() + 86400_000).toISOString() });
    const unpaidSchedule = await schedule();
    assert.equal(unpaidSchedule.status(), 402);
    assert.equal((await unpaidSchedule.json()).error, "PAYMENT_REQUIRED");
    evidence.commercialStage = "retainer-replay-verified";

    const observationPath = "/api/portal/me/payment-observation";
    const observationData = { deal_id: matterId };
    const handoff = await client.patch(origin + observationPath, { data: observationData });
    assert.ok((await json(handoff, "record Wise handoff")).handoff.evidenceId);
    await json(await post(client, observationPath, observationData), "record client submission");
    assert.equal((await schedule()).status(), 402);

    evidence.commercialStage = "synthetic-retainer-settlement";
    // The runner admits only the disposable local stack. Use the canonical
    // provider-verification RPC with synthetic evidence and no outbound request.
    const settlement = {
      p_deal_id: matterId, p_payment_reference: instruction.reference, p_provider_resource_id: randomUUID(),
      p_gross_amount: Number(instruction.amount), p_net_amount: Number(instruction.amount), p_fee_amount: 0,
      p_currency: offer.currency, p_settled_at: new Date().toISOString(),
      p_evidence_locator: "acceptance:synthetic-retainer", p_actor: "isolated-acceptance",
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await admin.rpc("confirm_wise_payment_from_provider_notification", settlement);
      assert.equal(result.error, null);
    }
    const collected = await admin.from("wise_provider_settlement_evidence").select("gross_amount").eq("deal_id", matterId);
    assert.equal(collected.error, null);
    assert.deepEqual(collected.data.map(row => cents(row.gross_amount)), [cents(quote.invoice_retainer)]);
    const paid = await matter("payment_confirmed,amount_paid,invoice_balance");
    assert.equal(paid.payment_confirmed, true);
    assert.equal(cents(paid.amount_paid), cents(quote.invoice_retainer));
    assert.equal(cents(paid.invoice_balance), cents(quote.invoice_balance));
    await json(await schedule(), "schedule after verified settlement");
    assert.equal((await matter("status")).status, "scheduled");
    const retainerFinance = (await projectedFinance()).projection;
    assert.equal(retainerFinance.validCollectionCents, offer.retainer_cents);
    assert.equal(retainerFinance.outstandingCents, offer.final_balance_cents);
    assert.equal(retainerFinance.retainerSatisfied, true);
    assert.equal(retainerFinance.financiallyCleared, false);
    evidence.commercialStage = "synthetic-retainer-and-scheduling-verified";

    const executionPath = `/api/deals/${matterId}/execute`;
    assert.equal((await post(client, executionPath, {})).status(), 403);
    await json(await post(operator, executionPath, {}), "start execution");
    const executing = await matter("status,deal_status,executed_at");
    assert.equal(executing.status, "in_execution");
    assert.equal(executing.deal_status, "in_execution");
    assert.ok(Number.isFinite(Date.parse(executing.executed_at)));
    evidence.commercialStage = "synthetic-execution-start-verified";

    const retainerColumns = "payment_status,payment_confirmed,payment_confirmed_at,payment_settlement_status,amount_paid,amount_due,wise_reference,wise_transaction_reference";
    const originalRetainer = await matter(retainerColumns);
    const release = () => post(releaseFounder, `/api/deals/${matterId}/release`, {});
    assert.equal((await release()).status(), 409);

    evidence.commercialStage = "final-balance-issuance";
    const balance = () => post(client, `/api/deals/${matterId}/pay`, { paymentType: "final_balance" });
    const instructions = await Promise.all((await Promise.all([balance(), balance()]))
      .map(response => json(response, "issue final balance")));
    assert.equal(instructions[0].reference, instructions[1].reference);
    assert.deepEqual(instructions.map(row => row.existing).sort(), [false, true]);
    const final = instructions[0];
    assert.equal(cents(final.amount), cents(quote.invoice_balance));
    assert.equal(final.currency, offer.currency);
    assert.deepEqual(await matter(retainerColumns), originalRetainer);
    assert.equal((await matter("balance_payment_status")).balance_payment_status, "pending");
    assert.equal((await admin.rpc("confirm_wise_payment_from_provider_notification", settlement)).error, null);
    assert.deepEqual(await matter(retainerColumns), originalRetainer);
    assert.equal((await matter("balance_payment_status")).balance_payment_status, "pending");
    assert.equal((await release()).status(), 409);

    evidence.commercialStage = "final-balance-settlement";
    const recover = (session, data) => post(session, "/api/admin/wise/reconciliation-exceptions", data);
    const finalEvidence = {
      matterId, paymentReference: final.reference, providerResourceId: randomUUID(),
      currency: final.currency, grossAmount: final.amount, netAmount: (cents(final.amount) - 1) / 100,
      feeAmount: 0.01, evidenceLocator: "acceptance:synthetic-final-balance",
      settledAt: new Date().toISOString(),
    };
    assert.equal((await recover(operator, finalEvidence)).status(), 403);
    assert.equal((await recover(founder, { ...finalEvidence, currency: "EUR" })).status(), 409);
    assert.equal((await recover(founder, { ...finalEvidence, providerResourceId: settlement.p_provider_resource_id })).status(), 409);
    const settled = await json(await recover(founder, finalEvidence), "settle final balance");
    assert.equal(settled.canonicalConfirmation.existing, false);
    const replay = await json(await recover(founder, finalEvidence), "replay final balance settlement");
    assert.equal(replay.canonicalConfirmation.existing, true);
    const wrongObligation = await admin.rpc("confirm_wise_payment_for_deal", {
      p_deal_id: matterId, p_payment_reference: instruction.reference,
      p_wise_transaction_reference: finalEvidence.providerResourceId,
      p_amount: Number(instruction.amount), p_currency: offer.currency, p_actor: "isolated-acceptance",
    });
    assert.match(wrongObligation.error?.message ?? "", /provider_resource_invalidated_or_mismatched/);
    assert.deepEqual(await matter(retainerColumns), originalRetainer);
    const clearance = await matter("status,balance_payment_status,balance_paid_at,balance_amount_received,is_paid_and_released");
    assert.equal(clearance.status, "in_execution");
    assert.equal(clearance.balance_payment_status, "paid");
    assert.ok(clearance.balance_paid_at);
    assert.equal(cents(clearance.balance_amount_received), cents(quote.invoice_balance));
    const collections = await admin.from("wise_provider_settlement_evidence").select("gross_amount")
      .eq("deal_id", matterId).not("confirmed_at", "is", null);
    assert.equal(collections.error, null);
    assert.equal(collections.data.length, 2);
    assert.equal(collections.data.reduce((total, row) => total + cents(row.gross_amount), 0), cents(quote.final_total));
    assert.equal((await balance()).status(), 409);
    assert.equal((await release()).status(), 409);
    assert.equal((await matter("is_paid_and_released")).is_paid_and_released, false);
    const finalFinance = await projectedFinance();
    assert.equal(finalFinance.projection.historicalGrossCollectionCents, offer.total_cents);
    assert.equal(finalFinance.projection.validCollectionCents, offer.total_cents);
    assert.equal(finalFinance.projection.financiallyCleared, true);
    assert.deepEqual(finalFinance.provider, { providerFeeCents: 1, providerNetPayoutCents: offer.total_cents - 1 });
    evidence.commercialStage = "synthetic-final-balance-verified-release-still-gated";

    // Roll back a full reversal and verify the live fixture can still release.
    const refundSignature = "public.invalidate_wise_final_balance(uuid,text,text,text,text,text,numeric,timestamptz,text,uuid)";
    const releaseActor = await admin.auth.admin.listUsers();
    assert.equal(releaseActor.error, null);
    const founderActor = releaseActor.data.users.find(user => user.email === credentials.get("founder").email);
    assert.ok(founderActor);
    const quoteSql = value => "'" + String(value).replaceAll("'", "''") + "'";
    const rollbackEvent = randomUUID();
    const rollbackArgs = [
      matterId, final.reference, finalEvidence.providerResourceId, rollbackEvent, "reversal",
      final.currency, final.amount, new Date().toISOString(), "acceptance:rollback-reversal", founderActor.id,
    ].map(quoteSql).join(",");
    assert.equal(sql(`
      select string_agg(has_function_privilege(role,${quoteSql(refundSignature)},'EXECUTE')::text, ',' order by role)
      from unnest(array['anon','authenticated','service_role']) role;
    `).trim(), "false,false,true");
    const rolledBack = sql(`begin; select public.invalidate_wise_final_balance(${rollbackArgs}); rollback;`);
    assert.equal(JSON.parse(rolledBack.trim()).status, "reversed");
    assert.deepEqual(await matter("status,balance_payment_status,balance_paid_at,balance_amount_received,is_paid_and_released"), clearance);
    assert.equal(sql(`
      select count(*) from public.matter_evidence_ledger where provider_event_id =
        ${quoteSql("wise-final-balance-invalidation:" + rollbackEvent)};
    `).trim(), "0");

    const custodyPath = `/api/dashboard/custody/${matterId}`;
    async function uploadVersion(stage, parent) {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText(`Synthetic ${stage} document for isolated acceptance`);
      const bytes = Buffer.from(await pdf.save());
      const id = randomUUID();
      const hash = createHash("sha256").update(bytes).digest("hex");
      const uploaded = await json(await releaseFounder.post(origin + custodyPath, {
        headers: { origin },
        multipart: {
          request_id: id, stage, ...(parent ? { parent_id: parent } : {}),
          file: { name: `${stage}.pdf`, mimeType: "application/pdf", buffer: bytes },
        },
        maxRedirects: 0, timeout: 90000,
      }), "record document version");
      assert.equal(uploaded.version_id, id);
      if (stage !== "intake_upload") {
        await json(await post(releaseFounder, custodyPath, {
          action: "approve", version_id: id, expected_sha256: hash, reason: "Synthetic exact-document review in the disposable acceptance suite",
        }), "approve document version");
      }
      return id;
    }
    evidence.commercialStage = "document-custody";
    const intakeVersion = await uploadVersion("intake_upload");
    const executedVersion = await uploadVersion("executed", intakeVersion);
    await uploadVersion("final_packet", executedVersion);
    evidence.commercialStage = "authorized-release";
    const released = await json(await release(), "release approved packet");
    assert.ok(released.hash);
    const releaseReplay = await json(await release(), "replay release");
    assert.equal(releaseReplay.hash, released.hash);
    const releases = await admin.from("custody_ledger").select("id", { count: "exact", head: true })
      .eq("deal_id", matterId).eq("event", "DOC_RELEASE_CONFIRMED");
    assert.equal(releases.error, null);
    assert.equal(releases.count, 1);
    assert.equal((await matter("is_paid_and_released")).is_paid_and_released, true);
    assert.deepEqual(await matter(retainerColumns), originalRetainer);
    evidence.commercialStage = "synthetic-release-verified";

    const transitionPath = `/api/admin/matters/${matterId}/status`;
    const transition = status => post(releaseFounder, transitionPath, { status });
    await json(await transition("in_transit"), "move released packet into transit");
    assert.equal((await matter("status")).status, "in_transit");
    const prematureDelivery = await transition("delivered");
    assert.equal(prematureDelivery.ok(), false);
    assert.equal((await matter("status")).status, "in_transit");

    evidence.commercialStage = "synthetic-delivery";
    const delivery = await admin.rpc("record_courier_delivery_transition", {
      p_matter_id: matterId,
      p_updates: { delivery_status: "delivered", delivery_timestamp: new Date().toISOString() },
      p_event: "DOC_DELIVERED", p_status: "delivered",
      p_notes: "Synthetic acceptance evidence; no carrier or customer delivery",
      p_metadata: { live_delivery: false },
    });
    assert.equal(delivery.error, null);
    assert.ok(delivery.data);
    await json(await transition("delivered"), "apply recorded synthetic delivery");
    await json(await transition("completed"), "close delivered Matter");
    assert.equal((await matter("status")).status, "completed");
    assert.deepEqual(await matter(retainerColumns), originalRetainer);
    evidence.commercialStage = "synthetic-delivery-and-close-verified";

    evidence.commercialStage = "synthetic-final-balance-invalidation";
    const adjustment = {
      ...finalEvidence, action: "invalidate_final_balance", kind: "refund",
      providerEventId: randomUUID(), amount: 0.01, occurredAt: new Date().toISOString(),
      evidenceLocator: "acceptance:synthetic-final-refund",
    };
    assert.equal((await recover(operator, adjustment)).status(), 403);
    for (const invalid of [
      { currency: "EUR" }, { amount: final.amount + 1 }, { providerResourceId: randomUUID() },
      { matterId: randomUUID() }, { paymentReference: instruction.reference },
    ]) {
      assert.equal((await recover(founder, { ...adjustment, ...invalid })).status(), 409);
    }
    const refund = await json(await recover(founder, adjustment), "record partial final refund");
    assert.deepEqual(refund.invalidation, { remaining: (cents(final.amount) - 1) / 100, status: "partially_refunded", existing: false });
    assert.equal((await json(await recover(founder, adjustment), "replay partial refund")).invalidation.existing, true);
    assert.equal((await recover(founder, { ...adjustment, amount: 0.02 })).status(), 409);
    assert.equal((await recover(founder, finalEvidence)).status(), 409);
    assert.equal((await release()).status(), 409);

    const reversal = {
      ...adjustment, kind: "reversal", providerEventId: randomUUID(),
      amount: (cents(final.amount) - 1) / 100,
      evidenceLocator: "acceptance:synthetic-final-reversal",
    };
    assert.equal((await recover(founder, { ...reversal, amount: 0.01 })).status(), 409);
    const [lateSettlement, reversed] = await Promise.all([recover(founder, finalEvidence), recover(founder, reversal)]);
    assert.equal(lateSettlement.status(), 409);
    assert.deepEqual((await json(reversed, "record final reversal")).invalidation, { remaining: 0, status: "reversed", existing: false });
    assert.equal((await json(await recover(founder, reversal), "replay final reversal")).invalidation.existing, true);
    assert.equal((await recover(founder, finalEvidence)).status(), 409);
    assert.deepEqual(await matter(retainerColumns), originalRetainer);
    assert.deepEqual(await matter("status,is_paid_and_released,balance_payment_status,balance_amount_received"), {
      status: "completed", is_paid_and_released: true, balance_payment_status: "reversed", balance_amount_received: 0,
    });
    const exceptions = await admin.from("matter_evidence_ledger").select("id", { count: "exact", head: true })
      .eq("matter_id", matterId).eq("event_type", "WISE_FINAL_BALANCE_POST_RELEASE_EXCEPTION");
    assert.equal(exceptions.error, null);
    assert.equal(exceptions.count, 2);
    const preserved = await admin.from("wise_provider_settlement_evidence").select("gross_amount")
      .eq("provider_resource_id", finalEvidence.providerResourceId).single();
    assert.equal(preserved.error, null);
    assert.equal(cents(preserved.data.gross_amount), cents(final.amount));
    const replacement = await balance();
    assert.equal(replacement.status(), 409);
    assert.equal((await replacement.json()).error, "FINAL_BALANCE_REPLACEMENT_REVIEW_REQUIRED");
    const reversedFinance = (await projectedFinance()).projection;
    assert.equal(reversedFinance.historicalGrossCollectionCents, offer.total_cents);
    assert.equal(reversedFinance.invalidatedCollectionCents, offer.final_balance_cents);
    assert.equal(reversedFinance.validCollectionCents, offer.retainer_cents);
    assert.equal(reversedFinance.outstandingCents, offer.final_balance_cents);
    assert.equal(reversedFinance.financiallyCleared, false);
    assert.equal(reversedFinance.replacementReviewRequired, true);
    assert.equal(reversedFinance.instruction, null);
    evidence.commercialStage = "replacement-review";
    const replacementReviewPath = "/api/admin/wise/reconciliation-exceptions";
    const queue = await json(await founder.get(origin + replacementReviewPath), "read replacement review queue");
    const entries = queue.replacementReviews.filter(entry => entry.matter_id === matterId);
    assert.equal(entries.length, 2);
    assert.ok(entries.every(entry => entry.released && entry.delivery === "delivered" &&
      entry.projection.outstandingCents === offer.final_balance_cents));
    const administrator = credentials.has("administrator") ? await login("administrator") : null;
    const reviewRequest = { action: "review_final_balance", eventId: entries[0].id, disposition: "escalated",
      notes: "Synthetic finance escalation; replacement remains under review." };
    // Denials: unauthorized roles, unknown events and cross-origin submissions.
    assert.equal((await post(client, replacementReviewPath, reviewRequest)).status(), 403);
    assert.equal((await post(operator, replacementReviewPath, reviewRequest)).status(), 403);
    assert.equal((await operator.get(origin + replacementReviewPath, { maxRedirects: 0 })).status(), 403);
    assert.equal((await post(founder, replacementReviewPath, { ...reviewRequest, eventId: randomUUID() })).status(), 404);
    assert.equal((await founder.post(origin + replacementReviewPath, {
      headers: { origin: "https://attacker.example" }, data: reviewRequest, maxRedirects: 0,
    })).status(), 403);
    // Concurrent conflicting submissions by two authorized reviewers: exactly one is recorded.
    const contenders = administrator
      ? [[founder, reviewRequest], [administrator, { ...reviewRequest, disposition: "reviewed", notes: "Concurrent administrator finding." }]]
      : [[founder, reviewRequest], [founder, { ...reviewRequest, notes: "Concurrent conflicting finding." }]];
    const raced = await Promise.all(contenders.map(([session, body]) => post(session, replacementReviewPath, body)));
    const statuses = raced.map(response => response.status());
    assert.deepEqual([...statuses].sort(), [201, 409], "one concurrent review wins, the other conflicts");
    const [winner, winningBody] = contenders[statuses.indexOf(201)];
    const [loser, losingBody] = contenders[statuses.indexOf(409)];
    assert.equal((await post(winner, replacementReviewPath, winningBody)).status(), 200, "compatible replay");
    assert.equal((await post(loser, replacementReviewPath, losingBody)).status(), 409, "conflicting replay");
    const recorded = await admin.from("matter_evidence_ledger").select("id,new_value", { count: "exact" })
      .eq("source", "wise-final-balance-review").eq("source_reference", reviewRequest.eventId);
    assert.equal(recorded.error, null);
    assert.equal(recorded.count, 1, "exactly one append-only finding");
    assert.deepEqual(recorded.data[0].new_value, { disposition: winningBody.disposition, notes: winningBody.notes });
    const refreshedQueue = await json(await founder.get(origin + replacementReviewPath), "reload replacement review queue");
    const savedReview = refreshedQueue.replacementReviews.find(entry => entry.id === reviewRequest.eventId);
    assert.equal(savedReview.review.new_value.disposition, winningBody.disposition);
    assert.equal(savedReview.unresolved, true);
    assert.equal(savedReview.projection.financiallyCleared, false);
    assert.equal(savedReview.projection.replacementReviewRequired, true);
    assert.equal(savedReview.projection.instruction, null, "review never creates a payment instruction");
    evidence.replacementReviewApi = {
      unauthorizedDenied: ["client", "operator"], unknownEventDenied: true, crossOriginDenied: true,
      concurrentReviewers: administrator ? ["founder", "administrator"] : ["founder", "founder"],
      concurrentOutcome: "one-recorded-one-conflict", persistedFindings: 1,
    };

    // Actual browser submission of the second finding at mobile width, then reload persistence.
    if (administrator) {
      evidence.commercialStage = "replacement-review-browser";
      const adminContext = contexts[contexts.length - 1];
      const reviewPage = await adminContext.newPage();
      await reviewPage.setViewportSize({ width: 390, height: 844 });
      const opened = await reviewPage.goto(origin + "/dashboard/payments/reconciliation", { waitUntil: "domcontentloaded" });
      assert.equal(opened?.status(), 200);
      const pending = reviewPage.locator("article").filter({ has: reviewPage.getByRole("button", { name: "Save review" }) });
      await pending.first().waitFor({ state: "visible", timeout: 90000 });
      assert.equal(await pending.count(), 1, "only the unreviewed event offers a review form");
      // The Disposition label wraps a select whose option reads "Record findings",
      // so address both controls by role rather than by label substring.
      await pending.getByRole("combobox").selectOption("reviewed");
      await pending.getByRole("textbox", { name: "Findings", exact: true }).fill("Browser-recorded synthetic finding; collection remains unauthorized.");
      const [submitted] = await Promise.all([
        reviewPage.waitForResponse(response => new URL(response.url()).pathname === replacementReviewPath &&
          response.request().method() === "POST"),
        pending.getByRole("button", { name: "Save review" }).click(),
      ]);
      assert.equal(submitted.status(), 201);
      await reviewPage.getByText("Findings recorded · financial state unresolved", { exact: true }).nth(1)
        .waitFor({ state: "visible", timeout: 90000 });
      await reviewPage.reload({ waitUntil: "domcontentloaded" });
      const persistedMarkers = reviewPage.getByText("Findings recorded · financial state unresolved", { exact: true });
      await persistedMarkers.nth(1).waitFor({ state: "visible", timeout: 90000 });
      assert.equal(await persistedMarkers.count(), 2, "both findings persist after reload and stay unresolved");
      assert.equal(await reviewPage.getByRole("button", { name: "Save review" }).count(), 0);
      const overflow = await reviewPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, "no horizontal overflow at 390px");
      const browserFinding = await admin.from("matter_evidence_ledger").select("actor_id,new_value")
        .eq("source", "wise-final-balance-review").eq("source_reference", entries[1].id).single();
      assert.equal(browserFinding.error, null);
      assert.equal(browserFinding.data.new_value.disposition, "reviewed");
      await reviewPage.close();
      evidence.replacementReviewBrowser = { role: "administrator", viewport: "390x844", submitted: 201,
        reloadPersisted: true, unresolvedAfterReview: true, horizontalOverflow: false };
    }
    evidence.commercialStage = "founder-financial-portfolio";
    const founderPage = await contexts[0].newPage();
    const dashboard = await founderPage.goto(origin + "/dashboard/founder", { waitUntil: "domcontentloaded" });
    assert.equal(dashboard?.status(), 200);
    const portfolio = founderPage.getByRole("region", { name: "Financial portfolio" });
    const renderedMetric = async label => portfolio.getByText(label, { exact: true })
      .locator("..").locator("dd").textContent();
    const usd = amount => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount / 100);
    assert.equal(await renderedMetric("Accepted obligations"), usd(offer.total_cents));
    assert.equal(await renderedMetric("Historical gross collections"), usd(offer.total_cents));
    assert.equal(await renderedMetric("Valid collections"), usd(offer.retainer_cents));
    assert.equal(await renderedMetric("Outstanding accepted receivables"), usd(offer.final_balance_cents));
    assert.equal(await renderedMetric("Verified final-balance refunds"), usd(1));
    assert.equal(await renderedMetric("Verified final-balance reversals"), usd(offer.final_balance_cents - 1));
    assert.equal(await renderedMetric("Post-release exceptions"), "1");
    assert.equal(await renderedMetric("Replacement reviews"), "1");
    await founderPage.close();
    evidence.commercialStage = "synthetic-final-balance-invalidation-verified";
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
}
