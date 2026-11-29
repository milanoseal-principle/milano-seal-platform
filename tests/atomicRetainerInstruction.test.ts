import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("approved retainer issuance is atomic, replayable and service-only", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table public.deals (
        id uuid primary key, deal_id text, status text, quote_review_required boolean,
        quote_approved_at timestamptz, quote_approved_by text, execution_truth jsonb,
        pricing_version text, original_total numeric, discount_amount numeric,
        payment_disposition text, payment_status text, payment_confirmed boolean,
        amount_paid numeric, payment_observed_at timestamptz, payment_attempt_id uuid,
        wise_transaction_reference text, currency text, final_total numeric,
        total_price numeric, invoice_retainer numeric, invoice_balance numeric,
        amount_due numeric, wise_reference text, payment_link text, client_name text, email text
      );
      create table public.matter_evidence_ledger (
        id uuid default gen_random_uuid(), matter_id uuid, event_type text, source text, occurred_at timestamptz,
        domain text, actor_type text, actor_id uuid, provider_event_id text unique, new_value jsonb
      );
      create table public.payments (
        id uuid primary key default gen_random_uuid(), matter_id uuid, wise_payment_url text,
        wise_reference text, payment_type text, payment_amount numeric, payment_currency text,
        payment_description text, payment_status text, payer_name text, payer_email text,
        payment_confirmed boolean default false
      );
    `);
    await db.exec(readFileSync("supabase/migrations/20261128045056_atomic_approved_retainer_instruction.sql", "utf8"));
    const id = "11111111-1111-4111-8111-111111111111";
    const approval = "2026-11-27T12:00:00Z";
    const reference = "MS-FIXTURE-R";
    const url = "https://wise.com/pay/business/fixture?ref=MS-FIXTURE-R&amount=6.88&currency=USD";
    const issue = (amount = 6.88, approvedAt = approval) => db.query<{ amount: string; existing: boolean }>(
      "select amount, existing from public.issue_approved_retainer_instruction($1,$2,$3,$4,$5,$6)",
      [id, approvedAt, amount, reference, url, "Synthetic retainer"],
    );
    await db.query(`insert into public.deals (
      id, deal_id, status, quote_review_required, quote_approved_at, quote_approved_by,
      execution_truth, payment_disposition, payment_status, payment_confirmed, amount_paid,
      currency, final_total, total_price, invoice_retainer, invoice_balance, amount_due
    ) values ($1,'MS-FIXTURE','awaiting_payment',false,$2,'fixture operator',
      '{"review_confirmed_by":"fixture","review_confirmed_at":"2026-11-27T11:00:00Z"}',
      'standard_payment','unpaid',false,0,'USD',13.75,13.75,6.88,6.87,6.88)`, [id, approval]);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(issue, /permission denied/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    await assert.rejects(issue, /APPROVED_RETAINER_REQUIRED/);
    await db.exec("reset role");
    await db.query("insert into public.matter_evidence_ledger(matter_id,event_type,source,occurred_at) values ($1,'canonical_quote_approved','operator_quote_builder',$2)", [id, approval]);
    await db.exec("alter table public.deals add constraint reject_mirror check (payment_link is null); set role service_role");
    await assert.rejects(() => issue(6.87), /APPROVED_RETAINER_REQUIRED/);
    await assert.rejects(() => issue(6.88, "2026-11-26T12:00:00Z"), /APPROVED_RETAINER_REQUIRED/);
    await assert.rejects(issue, /reject_mirror/);
    await db.exec("reset role");
    assert.deepEqual((await db.query("select id from public.payments")).rows, []);

    await db.exec("alter table public.deals drop constraint reject_mirror; set role service_role");
    assert.deepEqual((await issue()).rows, [{ amount: "6.88", existing: false }]);
    assert.deepEqual((await issue()).rows, [{ amount: "6.88", existing: true }]);
    await db.exec("reset role");
    assert.deepEqual((await db.query("select wise_reference, payment_link, payment_confirmed from public.deals")).rows,
      [{ wise_reference: reference, payment_link: url, payment_confirmed: false }]);
    await db.exec("update public.payments set payment_status = 'payment_pending'; set role service_role");
    await assert.rejects(issue, /RETAINER_RECONCILIATION_REQUIRED/);
    await db.exec("reset role");
    assert.equal((await db.query("select id from public.payments")).rows.length, 1);

    await db.exec(`
      create schema auth;
      create table auth.users (
        id uuid, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb, banned_until timestamptz
      );
      create table public.policy_versions (
        id uuid default gen_random_uuid(), policy_type text, status text, effective_at timestamptz,
        version text, content_sha256 text, content_reference text
      );
      update public.payments set payment_status = 'awaiting_payment';
      update public.deals set pricing_version = 'canonical-private-v2', original_total = 14.75,
        discount_amount = 1, email = 'owner@example.invalid';
      insert into public.policy_versions(policy_type,status,effective_at,version,content_sha256,content_reference)
      values ('TERMS_OF_SERVICE','active','2020-01-01','fixture-v1',repeat('a',64),'/terms');
    `);
    await db.exec(readFileSync("supabase/migrations/20261128144713_durable_client_quote_acceptance.sql", "utf8"));
    const owner = "22222222-2222-4222-8222-222222222222";
    const other = "33333333-3333-4333-8333-333333333333";
    for (const [actor, email] of [[owner, "owner@example.invalid"], [other, "other@example.invalid"]]) {
      await db.query("insert into auth.users values ($1,$2,now(),$3,null)", [actor, email, JSON.stringify({ role: "client" })]);
    }
    const read = async (actor: string) => (await db.query<{ offer: Record<string, unknown> }>(
      "select public.read_client_quote_offer($1,$2) offer", [id, actor],
    )).rows[0].offer;
    const acceptedIssue = () => db.query(
      "select existing from public.issue_accepted_retainer_instruction($1,$2,$3,$4,$5,$6)",
      [id, approval, 6.88, reference, url, "Synthetic retainer"],
    );
    await db.exec("set role authenticated");
    await assert.rejects(() => read(owner), /permission denied/);
    await db.exec("reset role; set role service_role");
    await assert.rejects(issue, /permission denied/);
    await assert.rejects(acceptedIssue, /CLIENT_QUOTE_ACCEPTANCE_REQUIRED/);
    await assert.rejects(() => read(other), /CLIENT_MATTER_REQUIRED/);
    await assert.rejects(() => db.query(
      "select public.read_client_quote_offer($1,$2)", [other, owner],
    ), /CLIENT_MATTER_REQUIRED/);
    const offer = await read(owner);
    assert.equal(offer.discount_cents, 100);
    const accept = async (shown = offer) => (await db.query<{ receipt: Record<string, unknown> }>(
      "select public.accept_client_quote_offer($1,$2,$3) receipt", [id, owner, JSON.stringify(shown)],
    )).rows[0].receipt;
    await assert.rejects(() => accept({ ...offer, total_cents: 1374 }), /CLIENT_QUOTE_CHANGED/);
    await assert.rejects(() => accept({ ...offer, currency: "EUR" }), /CLIENT_QUOTE_CHANGED/);
    await assert.rejects(() => accept({ ...offer, terms_version: "old" }), /CLIENT_QUOTE_CHANGED/);
    const accepted = await accept();
    assert.deepEqual(await accept(), accepted);
    assert.deepEqual((await acceptedIssue()).rows, [{ existing: true }]);
    await db.exec("reset role");
    assert.equal((await db.query("select id from public.matter_evidence_ledger where event_type = 'canonical_quote_accepted'")).rows.length, 1);
    await db.query("update auth.users set banned_until = now() + interval '1 hour' where id = $1", [owner]);
    await db.exec("set role service_role");
    await assert.rejects(() => accept(), /CLIENT_MATTER_REQUIRED/);
    await db.exec("reset role");
    await db.query("update auth.users set banned_until = null where id = $1", [owner]);
    await db.exec("update public.deals set quote_approved_at = quote_approved_at + interval '1 minute'; set role service_role");
    await assert.rejects(() => accept(), /CLIENT_QUOTE_UNAVAILABLE/);
    await db.exec("reset role");
    await db.query("update public.deals set quote_approved_at = $1", [approval]);
    await db.exec("update public.policy_versions set status = 'retired'; set role service_role");
    await assert.rejects(acceptedIssue, /QUOTE_TERMS_UNAVAILABLE/);
    await db.exec("reset role");
    await db.exec(`
      insert into public.policy_versions(policy_type,status,effective_at,version,content_sha256,content_reference)
      values ('TERMS_OF_SERVICE','active','2020-01-01','fixture-v2',repeat('b',64),'/terms-v2');
      set role service_role;
    `);
    const renewed = await read(owner);
    assert.equal(renewed.quote_id, offer.quote_id);
    assert.notEqual(renewed.terms_id, offer.terms_id);
    await assert.rejects(() => accept(), /CLIENT_QUOTE_CHANGED/);
    await assert.rejects(() => accept(renewed), /CLIENT_QUOTE_ACCEPTANCE_CONFLICT/);
    await db.exec("reset role");
    await db.exec(readFileSync("supabase/migrations/20261128151331_quote_acceptance_terms_supersession.sql", "utf8"));
    await db.exec("set role service_role");
    await assert.rejects(acceptedIssue, /CLIENT_QUOTE_ACCEPTANCE_REQUIRED/);
    await assert.rejects(() => accept(), /CLIENT_QUOTE_CHANGED/);
    const renewedReceipt = await accept(renewed);
    assert.notEqual(renewedReceipt.acceptance_id, accepted.acceptance_id);
    assert.deepEqual(await accept(renewed), renewedReceipt);
    assert.deepEqual((await acceptedIssue()).rows, [{ existing: true }]);
    await db.exec("reset role");
    const receipts = await db.query<{ id: string; new_value: unknown }>(
      "select id,new_value from public.matter_evidence_ledger where event_type='canonical_quote_accepted'",
    );
    assert.equal(receipts.rows.length, 2);
    assert.deepEqual(receipts.rows.find((row) => row.id === accepted.acceptance_id)?.new_value, offer);

    await db.exec("update public.deals set original_total = original_total + 1, discount_amount = discount_amount + 1; set role service_role");
    const changedDiscount = await read(owner);
    await assert.rejects(() => accept(renewed), /CLIENT_QUOTE_CHANGED/);
    await assert.rejects(() => accept(changedDiscount), /CLIENT_QUOTE_ACCEPTANCE_CONFLICT/);
    await assert.rejects(acceptedIssue, /CLIENT_QUOTE_ACCEPTANCE_REQUIRED/);
    await db.exec("reset role");



  } finally {
    await db.close();
  }
});

test("the retainer endpoint refuses a replay that differs from its canonical instruction", async (t) => {
  const [{ NextRequest }, { receivePaymentInstruction }] = await Promise.all([
    import("next/server"), import("@/lib/payments/instruction"),
  ]);
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key",
    MS_LOCAL_APPROVED_CHECKOUT: "true",
    MS_HOSTED_APPROVED_CHECKOUT: "false",
    VERCEL_ENV: "",
    NODE_ENV: "test",
    NEXT_PUBLIC_WISE_HANDLE: "synthetic-beneficiary",
  };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const matterId = "11111111-1111-4111-8111-111111111111";
  let mismatch: Record<string, unknown> = {};
  let automatic = false;
  let instructionCalls = 0;
  let instructionRpcAvailable = true;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, process.env.NEXT_PUBLIC_SUPABASE_URL);
    if (url.pathname.endsWith("/deals")) {
      return Response.json([{
        id: matterId, deal_id: "MS-FIXTURE", currency: "USD", amount_due: 6.88,
        quote_review_required: false, quote_approved_at: "2026-11-27T12:00:00Z",
        quote_approved_by: automatic ? "automatic-quote-policy" : "fixture operator",
      }]);
    }
    instructionCalls += 1;
    assert.ok(url.pathname.endsWith("/rpc/issue_accepted_retainer_instruction"));
    if (!instructionRpcAvailable) return Response.json({ code: "PGRST202" }, { status: 404 });
    const payload = await request.json();
    assert.equal(payload.p_quote_approved_at, "2026-11-27T12:00:00Z");
    assert.equal(payload.p_reference, "MS-FIXTURE-R");
    const link = new URL(payload.p_url);
    assert.equal(link.pathname, "/pay/r/synthetic-beneficiary");
    assert.equal(link.searchParams.get("amount"), "6.88");
    assert.equal(link.searchParams.get("currency"), "USD");
    assert.equal(link.searchParams.get("reference"), "MS-FIXTURE-R");
    return Response.json({
      payment_url: payload.p_url, reference: payload.p_reference, amount: payload.p_amount,
      currency: "USD", description: "fixture", payment_status: "awaiting_payment", existing: true,
      ...mismatch,
    });
  });
  const pay = (paymentType = "retainer") => receivePaymentInstruction(new NextRequest("http://localhost/api/pay", {
    method: "POST", body: JSON.stringify({ paymentType }),
  }), { params: Promise.resolve({ id: matterId }) });

  for (const altered of [
    { payment_url: "https://wise.com/pay/r/another-beneficiary?amount=6.88&currency=USD&reference=MS-FIXTURE-R" },
    { amount: 6.87 }, { currency: "EUR" }, { reference: "MS-OTHER-R" },
  ]) {
    mismatch = altered;
    const response = await pay();
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "RETAINER_REVIEW_REQUIRED" });
  }
  mismatch = {};
  const response = await pay();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).existing, true);

  automatic = true;
  const before = instructionCalls;
  process.env.MS_LOCAL_APPROVED_CHECKOUT = "false";
  const disabled = await pay();
  assert.equal(disabled.status, 409);
  assert.deepEqual(await disabled.json(), { error: "AUTOMATIC_QUOTE_CHECKOUT_DISABLED" });
  assert.equal(instructionCalls, before);

  process.env.MS_LOCAL_APPROVED_CHECKOUT = "true";
  const unauthorizedFinal = await pay("final_balance");
  assert.equal(unauthorizedFinal.status, 403);
  assert.deepEqual(await unauthorizedFinal.json(), { error: "FINAL_BALANCE_AUTHORIZATION_REQUIRED" });
  for (const type of ["rush_upgrade", "translation_addon", "additional_apostille", "supplemental"]) {
    const unsupported = await pay(type);
    assert.equal(unsupported.status, 409);
    assert.deepEqual(await unsupported.json(), { error: "AUTOMATIC_QUOTE_CHECKOUT_DISABLED" });
  }
  assert.equal(instructionCalls, before);
  const allowed = await pay();
  assert.equal(allowed.status, 200);
  assert.equal(instructionCalls, before + 1);

  Object.assign(process.env, { NODE_ENV: "production" });
  process.env.VERCEL_ENV = "production";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://checkout-fixture.supabase.co";
  process.env.MS_HOSTED_APPROVED_CHECKOUT = "true";
  assert.equal((await pay()).status, 409, "hosted opt-in leaves automatic quotes disabled");
  assert.equal((await pay("final_balance")).status, 409, "hosted opt-in leaves automatic balances disabled");
  automatic = false;
  assert.equal((await pay()).status, 200, "hosted approved checkout uses the acceptance RPC");
  assert.equal(instructionCalls, before + 2);

  instructionRpcAvailable = false;
  const unavailable = await pay();
  assert.equal(unavailable.status, 503, "older schema fails closed without attempting the legacy writer");
  assert.deepEqual(await unavailable.json(), { error: "WISE_INSTRUCTION_UNAVAILABLE" });
  assert.equal(instructionCalls, before + 3);

});
