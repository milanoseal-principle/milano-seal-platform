import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { evaluateSchedulingGate } from "@/lib/scheduling/complimentarySchedulingGate";
import { resolvePersistedAutomaticQuoteEligibility } from "@/lib/pricing/persistedAutomaticQuoteEligibility";

const matter = "11111111-1111-4111-8111-111111111111";
const reviewer = "22222222-2222-4222-8222-222222222222";
const founder = "33333333-3333-4333-8333-333333333333";
const shipment = "44444444-4444-4444-8444-444444444444";
const execution = "55555555-5555-4555-8555-555555555555";
const truth = {
  execution_method: "in_person", notarization_requirement: "required", notarial_act: "jurat",
  authentication_requirement: "not_required", signer_location: "Largo, Florida",
  execution_location: "Largo, Florida", review_confirmed_by: reviewer, review_confirmed_at: "2026-11-27T12:00:00Z",
};

test("policy approval derives evidence, persists one approval and fails closed on drift or revocation", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create table auth.users(id uuid, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb, banned_until timestamptz);
      create table public.deals(
        id uuid primary key, status text, payment_status text, amount_paid numeric, payment_confirmed boolean,
        payment_observed_at timestamptz, payment_attempt_id uuid, quote_approved_at timestamptz, document_type text,
        origin_state text, destination_country text, docs_count integer, signers integer, witnesses integer,
        execution_tier text, discount_code text, discount_amount numeric, execution_truth jsonb,
        witness_type text, translation boolean, after_hours boolean, urgency text, miles numeric, updated_at timestamptz
      );
      create table public.matter_evidence_ledger(
        id uuid default gen_random_uuid(), matter_id uuid, event_type text, domain text, actor_type text, actor_id uuid,
        occurred_at timestamptz default now(), source text, source_reference text, provider_event_id text, reason text,
        new_value jsonb, metadata jsonb
      );
      create unique index fixture_operation on public.matter_evidence_ledger(provider_event_id) where provider_event_id is not null;
      create table public.shippo_shipments(
        id uuid, matter_id uuid, rate_status text, rate_currency text, rate_selected_at timestamptz, rate_expires_at timestamptz,
        selected_by uuid, shippo_rate_id text, shippo_shipment_id text, pricing_snapshot_hash text,
        provider_rate_amount numeric, tier_courier_credit numeric, client_courier_charge numeric
      );
    `);
    await db.exec(readFileSync("supabase/migrations/20261128152303_approved_automatic_quote_policy.sql", "utf8"));
    await db.query("insert into auth.users values ($1,null,now(),$2,null),($3,null,now(),$4,null)", [
      founder, JSON.stringify({ role: "founder" }), reviewer, JSON.stringify({ role: "admin" }),
    ]);
    await db.query(`insert into public.deals(id,status,payment_status,amount_paid,payment_confirmed,document_type,
      origin_state,destination_country,docs_count,signers,witnesses,execution_tier,execution_truth,
      translation,after_hours,urgency,updated_at)
      values($1,'under_review','unpaid',0,false,'Affidavit','Florida','United States',1,1,0,'priority',$2,
      false,false,'standard','2026-11-27T12:00:00Z')`, [matter, JSON.stringify(truth)]);
    await db.query(`insert into public.matter_evidence_ledger(id,matter_id,event_type,source,actor_type,actor_id,occurred_at,new_value,metadata)
      values($1,$2,'EXECUTION_REVIEW_CONFIRMED','operator_execution_review','operator',$3,now(),$4,$5)`, [
      execution, matter, reviewer, JSON.stringify(truth),
      JSON.stringify({ document_type: "Affidavit", origin_state: "Florida", destination_country: "United States", document_count: 1, signer_count: 1, witness_count: 0 }),
    ]);
    await db.query(`insert into public.shippo_shipments values($1,$2,'SHIPPING_RATE_SELECTED','USD',
      now()-interval '1 minute',now()+interval '1 hour',$3,'rate','shipment',repeat('a',64),62.51,50,12.51)`, [shipment, matter, reviewer]);

    const approve = (actor = founder, expected = "2026-11-27T12:00:00Z") => db.query<{ id: string }>(
      "select public.approve_automatic_quote_policy($1,$2,'fixture-v1','canonical-private-v2',now(),now()+interval '10 minutes',$3,'fixture-approval',$4) id",
      [matter, actor, shipment, expected],
    );
    const load = async () => (await db.query<{ policy: Record<string, unknown> | null }>(
      "select public.read_automatic_quote_policy($1) policy", [matter],
    )).rows[0].policy;
    await db.exec("set role authenticated");
    await assert.rejects(load, /permission denied/);
    await db.exec("reset role; set role service_role");
    assert.equal(await load(), null);
    await assert.rejects(() => approve(reviewer), /QUOTE_POLICY_APPROVER_REQUIRED/);
    await assert.rejects(() => approve(founder, "2026-11-27T11:00:00Z"), /QUOTE_POLICY_EVIDENCE_REQUIRED/);
    const id = (await approve()).rows[0].id;
    assert.equal((await load())?.id, id);
    await assert.rejects(approve, /fixture_operation/);
    await db.exec("reset role");
    await db.exec(`
      alter table public.deals
        add column deal_status text, add column lane text, add column matter_pricing_type text,
        add column quote_execution_method text, add column pricing_version text,
        add column base_price numeric, add column witness_total numeric, add column eligible_subtotal numeric,
        add column non_discountable_total numeric, add column original_total numeric, add column final_total numeric,
        add column total_price numeric, add column invoice_subtotal numeric, add column invoice_retainer numeric,
        add column invoice_balance numeric, add column amount_due numeric, add column currency text,
        add column quote_breakdown jsonb, add column quote_review_required boolean,
        add column quote_review_reasons jsonb, add column quote_approved_by text,
        add column deal_id text, add column email text, add column client_name text,
        add column payment_disposition text, add column wise_transaction_reference text,
        add column wise_reference text, add column payment_link text;
      create table public.policy_versions(
        id uuid default gen_random_uuid(), policy_type text, status text, effective_at timestamptz,
        version text, content_sha256 text, content_reference text
      );
      create table public.payments(
        id uuid primary key default gen_random_uuid(), matter_id uuid, wise_payment_url text,
        wise_reference text, payment_type text, payment_amount numeric, payment_currency text,
        payment_description text, payment_status text, payer_name text, payer_email text,
        payment_confirmed boolean default false
      );
      insert into public.policy_versions(policy_type,status,effective_at,version,content_sha256,content_reference)
      values ('TERMS_OF_SERVICE','active','2020-01-01','fixture-v1',repeat('a',64),'/terms');
      insert into auth.users values ('55555555-5555-4555-8555-555555555555',
        'checkout-owner@example.invalid',now(),'{"role":"client"}',null);
      update public.deals set deal_id='MS-FIXTURE', email='checkout-owner@example.invalid',
        payment_disposition='standard_payment';
    `);
    for (const migration of [
      "20261128045056_atomic_approved_retainer_instruction",
      "20261128144713_durable_client_quote_acceptance",
      "20261128151331_quote_acceptance_terms_supersession",
    ]) {
      await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, "utf8"));
    }
    await db.exec(readFileSync("supabase/migrations/20261128153224_persist_policy_authorized_quote.sql", "utf8"));
    const persisted = await load();
    assert.ok(persisted);
    const quote = {
      currency: "USD", pricingVersion: "canonical-private-v2", evidence: persisted.evidence,
      totalCents: 1375, retainerCents: 688, finalBalanceCents: 687, discountCents: 0,
      courierChargeCents: 1251, tierCreditCents: 5000, eligibleSubtotalCents: 124, nonDiscountableCents: 1251,
      lane: "Fixture Priority", baseCents: 124, witnessCents: 0, executionMethod: "in_person",
      breakdown: [{ amount: 1.24 }, { amount: 12.51 }],
    };
    const issue = (expected = quote) => db.query<{ result: { quote_id: string; replayed: boolean } }>(
      "select public.persist_automatic_quote($1,$2,$3) result", [matter, id, JSON.stringify(expected)],
    );
    await db.exec("begin; set local role service_role; savepoint before_attempt");
    await assert.rejects(issue, /AUTOMATIC_QUOTE_AUTHORITY_REQUIRED/);
    await db.exec("rollback to before_attempt");
    await db.query("select public.attest_automatic_quote_amounts($1,$2,$3,$4)", [matter, id, founder, JSON.stringify(quote)]);
    await db.exec("savepoint after_attestation");
    await assert.rejects(() => issue({ ...quote, totalCents: 1376 }), /AUTOMATIC_QUOTE_AUTHORITY_REQUIRED/);
    await db.exec("rollback to after_attestation");
    const issued = (await issue()).rows[0].result;
    assert.equal(issued.replayed, false);
    assert.deepEqual((await issue()).rows[0].result.quote_id, issued.quote_id);
    const owner = "55555555-5555-4555-8555-555555555555";
    const readOffer = (actor: string) => db.query<{ offer: Record<string, unknown> }>(
      "select public.read_client_quote_offer($1,$2) offer", [matter, actor],
    );
    await db.exec("savepoint before_client_offer");
    await assert.rejects(() => readOffer(reviewer), /CLIENT_MATTER_REQUIRED/);
    await db.exec("rollback to before_client_offer");
    const offer = (await readOffer(owner)).rows[0].offer;
    assert.equal(offer.quote_id, issued.quote_id);
    assert.equal(offer.total_cents, 1375);
    assert.equal(offer.retainer_cents, 688);
    assert.equal(offer.final_balance_cents, 687);
    const accept = (presentedOffer = offer) => db.query("select public.accept_client_quote_offer($1,$2,$3)", [
      matter, owner, JSON.stringify(presentedOffer),
    ]);
    await db.exec("savepoint before_offer_acceptance");
    for (const alteredOffer of [{ ...offer, total_cents: 1374 }, { ...offer, currency: "EUR" }]) {
      await assert.rejects(() => accept(alteredOffer), /CLIENT_QUOTE_CHANGED/);
      await db.exec("rollback to before_offer_acceptance");
    }
    const issueRetainer = () => db.query(
      "select amount::numeric(12,2), existing from public.issue_accepted_retainer_instruction($1,$2,$3,$4,$5,$6)",
      [matter, offer.quote_version, 6.88, "MS-FIXTURE-R",
        "https://wise.com/pay/business/fixture?ref=MS-FIXTURE-R&amount=6.88&currency=USD", "Synthetic retainer"],
    );
    await assert.rejects(issueRetainer, /CLIENT_QUOTE_ACCEPTANCE_REQUIRED/);
    await db.exec("rollback to before_offer_acceptance");
    const receipt = (await accept()).rows;
    assert.deepEqual((await accept()).rows, receipt);
    assert.deepEqual((await issueRetainer()).rows, [{ amount: "6.88", existing: false }]);
    assert.deepEqual((await issueRetainer()).rows, [{ amount: "6.88", existing: true }]);
    await db.exec("reset role");
    assert.deepEqual((await db.query(
      "select matter_id,payment_amount::numeric(12,2),payment_confirmed from public.payments",
    )).rows, [{ matter_id: matter, payment_amount: "6.88", payment_confirmed: false }]);
    const { rows: [checkoutMatter] } = await db.query<{
      id: string; payment_status: string; payment_confirmed: boolean;
    }>("select id, payment_status, payment_confirmed from public.deals");
    assert.deepEqual(checkoutMatter, { id: matter, payment_status: "unpaid", payment_confirmed: false });
    const scheduling = evaluateSchedulingGate({ matter: checkoutMatter });
    assert.equal(scheduling.schedulingEligible, false);
    assert.equal(scheduling.paymentRequirementSatisfied, false);
    assert.equal((await db.query(
      "select id from public.matter_evidence_ledger where matter_id = $1 and event_type = 'canonical_quote_accepted'",
      [matter],
    )).rows.length, 1);
    // The same accepted quote and original retainer remain authoritative after
    // policy expiry or a later revocation. Simulate only the settled projection.
    await db.exec(`
      alter table public.deals add column payment_confirmed_at timestamptz,
        add column payment_settlement_status text, add column executed_at timestamptz,
        add column balance_paid_at timestamptz, add column balance_payment_status text,
        add column balance_amount_received numeric, add column balance_payment_link text;
      create table public.wise_reconciliation_exceptions(deal_id uuid, status text, reason text);
      alter table public.payments add column created_at timestamptz;
      update public.payments set created_at=clock_timestamp();
      update public.deals set status='in_execution', payment_status='paid', payment_confirmed=true,
        payment_confirmed_at=clock_timestamp(), payment_settlement_status='cleared', executed_at=clock_timestamp(),
        amount_paid=6.88, payment_attempt_id=gen_random_uuid(), wise_transaction_reference='fixture-resource';
      insert into public.matter_evidence_ledger(matter_id,event_type,source,source_reference,metadata)
        select id,'WISE_ATTEMPT_SETTLEMENT_CONFIRMED','wise-attempt-authority','fixture-resource',
          jsonb_build_object('amount',6.88,'currency','USD','reference',wise_reference) from public.deals;
    `);
    const originalFinalAuthority = readFileSync("supabase/migrations/20261129160000_atomic_final_balance_authority.sql", "utf8");
    await db.exec(originalFinalAuthority.slice(
      originalFinalAuthority.indexOf("create function public.accepted_final_balance_due"),
      originalFinalAuthority.indexOf("create function public.confirm_wise_final_balance_from_provider_notification"),
    ));
    await db.exec(readFileSync("supabase/migrations/20261129224146_accepted_automatic_policy_final_balance.sql", "utf8")
      .replace(/^begin;|commit;\s*$/g, ""));
    const due = () => db.query("select public.accepted_final_balance_due(d)::numeric(12,2) due from public.deals d");
    assert.deepEqual((await due()).rows, [{ due: "6.87" }]);
    await db.exec("savepoint final_balance_instruction");
    const issueBalance = (amount = 6.87) => db.query(
      "select amount::numeric(12,2),existing from public.issue_final_balance_instruction($1,$2,$3,'USD',$4,$5,$6)",
      [matter, owner, amount, "MS-FIXTURE-F", "https://wise.com/pay/fixture", "Synthetic balance"],
    );
    await assert.rejects(() => issueBalance(6.88), /FINAL_BALANCE_REVIEW_REQUIRED/);
    await db.exec("rollback to final_balance_instruction");
    assert.deepEqual((await issueBalance()).rows, [{ amount: "6.87", existing: false }]);
    assert.deepEqual((await issueBalance()).rows, [{ amount: "6.87", existing: true }]);
    assert.deepEqual((await db.query("select wise_reference,payment_status from public.deals")).rows,
      [{ wise_reference: "MS-FIXTURE-R", payment_status: "paid" }]);
    await db.exec("rollback to final_balance_instruction");
    await db.exec("savepoint final_balance_evidence");
    await db.exec(`update public.matter_evidence_ledger set new_value=new_value || '{"totalCents": 1376}' where event_type='automatic_quote_amounts_attested';`);
    await assert.rejects(due, /FINAL_BALANCE_REVIEW_REQUIRED/);
    await db.exec("rollback to final_balance_evidence");
    await db.query(`insert into public.matter_evidence_ledger(matter_id,event_type,source,provider_event_id,occurred_at)
      values($1,'automatic_quote_policy_revoked','automatic_quote_policy',$2,clock_timestamp())`,
      [matter, "automatic-quote-policy-revoked:" + id]);
    assert.deepEqual((await due()).rows, [{ due: "6.87" }]);
    await db.exec("update public.matter_evidence_ledger set occurred_at='2020-01-01' where event_type='automatic_quote_policy_revoked'");
    await assert.rejects(due, /FINAL_BALANCE_REVIEW_REQUIRED/);
    await db.exec("rollback to final_balance_evidence");
    await db.exec("rollback");
    assert.equal((await db.query<{ status: string }>("select status from public.deals")).rows[0].status, "under_review");

    await db.exec("update public.shippo_shipments set rate_expires_at = now() - interval '1 second'; set role service_role");
    assert.equal(await load(), null);
    await db.exec("reset role; update public.deals set destination_country='Italy'; set role service_role");
    assert.equal(await load(), null);
    await db.query("select public.revoke_automatic_quote_policy($1,$2,$3,'synthetic withdrawal')", [matter, founder, id]);
    await db.query("select public.revoke_automatic_quote_policy($1,$2,$3,'synthetic retry')", [matter, founder, id]);
    await db.exec("reset role");
    assert.equal((await db.query("select id from public.matter_evidence_ledger where source='automatic_quote_policy'")).rows.length, 2);
  } finally {
    await db.close();
  }
});

test("the server resolver uses only the persisted policy and verified tier courier credit", async (t) => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key",
    MS_LOCAL_APPROVED_CHECKOUT: "true",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const now = Date.now();
  const validTime = new Date(now + 300_000).toISOString();
  const start = new Date(now - 60_000).toISOString();
  const scope = {
    documentType: "Affidavit", originState: "Florida", destinationCountry: "United States", tier: "priority",
    executionReviewId: execution, clientRequirementsEvidenceId: execution, addOnEvidenceId: execution,
    courier: { disposition: "verified", evidenceId: shipment, clientChargeCents: 1251 },
    facts: { execution_truth: truth, document_count: 1, signer_count: 1 },
  };
  const response = {
    id: "66666666-6666-4666-8666-666666666666", approved_by: founder, version: "fixture-v1",
    pricing_version: "canonical-private-v2", effective_at: start, expires_at: validTime, discount_authority: "none",
    evidence: {
      matter_version: start, scope,
      courier: { rate_id: "fixture-rate", snapshot_hash: "a".repeat(64), selected_at: start,
        expires_at: validTime, provider_rate_amount: "62.51", tier_credit: 5000 },
    },
  };
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/read_automatic_quote_policy`);
    assert.deepEqual(await request.json(), { p_matter: matter });
    requests += 1;
    return Response.json(response);
  });
  const eligibility = await resolvePersistedAutomaticQuoteEligibility(matter);
  assert.equal(eligibility.status, "eligible");
  if (eligibility.status === "eligible") {
    assert.equal(eligibility.policyVersion, "fixture-v1");
    assert.equal(eligibility.totalCents, eligibility.retainerCents + eligibility.finalBalanceCents);
  }
  response.evidence.courier.tier_credit = 4999;
  assert.equal((await resolvePersistedAutomaticQuoteEligibility(matter)).status, "review_required");
  process.env.MS_LOCAL_APPROVED_CHECKOUT = "false";
  assert.equal((await resolvePersistedAutomaticQuoteEligibility(matter)).status, "review_required");
  assert.equal(requests, 2);
});
