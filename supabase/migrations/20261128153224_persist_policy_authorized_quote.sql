begin;

-- A separate immutable attestation binds exact composer output to the founder's
-- approved policy. The writer cannot substitute a caller-supplied price.
create function public.attest_automatic_quote_amounts(
  p_matter uuid, p_policy uuid, p_actor uuid, p_quote jsonb
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  policy jsonb := public.read_automatic_quote_policy(p_matter);
  event_id uuid;
  total numeric;
  retainer numeric;
  balance numeric;
  operation text := 'automatic-quote-amounts:' || p_policy;
begin
  if policy is null or policy->>'id' is distinct from p_policy::text
    or policy->>'approved_by' is distinct from p_actor::text then
    raise exception 'AUTOMATIC_QUOTE_APPROVER_REQUIRED' using errcode = '42501';
  end if;
  total := (p_quote->>'totalCents')::numeric;
  retainer := (p_quote->>'retainerCents')::numeric;
  balance := (p_quote->>'finalBalanceCents')::numeric;
  if p_quote->>'currency' is distinct from 'USD'
    or p_quote->>'pricingVersion' is distinct from policy->>'pricing_version'
    or p_quote->'evidence' is distinct from policy->'evidence'
    or p_quote->'discountCents' is distinct from '0'::jsonb
    or total is null or total <= 0 or total > 9007199254740991 or trunc(total) <> total
    or retainer is distinct from ceil(total / 2)
    or balance is distinct from total - retainer
    or p_quote->'courierChargeCents' is distinct from policy#>'{evidence,scope,courier,clientChargeCents}'
    or p_quote->'tierCreditCents' is distinct from policy#>'{evidence,courier,tier_credit}'
    or jsonb_typeof(p_quote->'breakdown') is distinct from 'array'
    or (select sum((item->>'amount')::numeric * 100) from jsonb_array_elements(p_quote->'breakdown') item)
      is distinct from total
    or (p_quote->>'eligibleSubtotalCents')::numeric is null
    or (p_quote->>'nonDiscountableCents')::numeric is null
    or (p_quote->>'eligibleSubtotalCents')::numeric + (p_quote->>'nonDiscountableCents')::numeric is distinct from total
    or nullif(btrim(p_quote->>'lane'), '') is null
    or (p_quote->>'baseCents')::numeric is null
    or (p_quote->>'witnessCents')::numeric is null
    or p_quote->>'executionMethod' is null then
    raise exception 'INVALID_ATTESTED_QUOTE_AMOUNTS' using errcode = '22023';
  end if;

  select id into event_id from public.matter_evidence_ledger
  where matter_id = p_matter and provider_event_id = operation
    and event_type = 'automatic_quote_amounts_attested' and source = 'automatic_quote_policy'
    and actor_id = p_actor and new_value = p_quote;
  if found then return event_id; end if;

  insert into public.matter_evidence_ledger(
    matter_id, event_type, domain, actor_type, actor_id, source, provider_event_id, new_value
  ) values (
    p_matter, 'automatic_quote_amounts_attested', 'pricing', 'operator', p_actor,
    'automatic_quote_policy', operation, p_quote
  ) returning id into event_id;
  return event_id;
end;
$$;

create function public.persist_automatic_quote(
  p_matter uuid, p_policy uuid, p_quote jsonb
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d public.deals;
  event public.matter_evidence_ledger;
  policy jsonb;
  approved_at timestamptz;
  operation text := 'automatic-quote-issued:' || p_policy;
begin
  select * into d from public.deals where id = p_matter for update;
  if not found then raise exception 'MATTER_NOT_FOUND' using errcode = 'P0002'; end if;
  select * into event from public.matter_evidence_ledger
  where matter_id = p_matter and provider_event_id = operation;
  if found then
    if event.source is distinct from 'automatic_quote_policy'
      or event.event_type is distinct from 'canonical_automatic_quote_approved'
      or event.new_value is distinct from p_quote then
      raise exception 'AUTOMATIC_QUOTE_REPLAY_CONFLICT' using errcode = '22023';
    end if;
    return jsonb_build_object('quote_id', event.id, 'quote_approved_at', event.occurred_at, 'replayed', true);
  end if;

  -- Re-acquire and validate current Matter, reviewer, Shippo, policy and founder
  -- authority under the same lock as the financial writes.
  policy := public.read_automatic_quote_policy(p_matter);
  if policy is null or policy->>'id' is distinct from p_policy::text
    or policy->>'pricing_version' is distinct from 'canonical-private-v2'
    or policy->>'discount_authority' is distinct from 'none'
    or exists (select 1 from public.payments p where p.matter_id = p_matter)
    or not exists (
      select 1 from public.matter_evidence_ledger e where e.matter_id = p_matter
        and e.provider_event_id = 'automatic-quote-amounts:' || p_policy
        and e.event_type = 'automatic_quote_amounts_attested' and e.source = 'automatic_quote_policy'
        and e.actor_type = 'operator' and e.actor_id::text = policy->>'approved_by'
        and e.new_value = p_quote and e.new_value->'evidence' = policy->'evidence'
    ) then
    raise exception 'AUTOMATIC_QUOTE_AUTHORITY_REQUIRED' using errcode = '22023';
  end if;

  approved_at := clock_timestamp();
  if approved_at >= (policy->>'expires_at')::timestamptz
    or approved_at >= (policy#>>'{evidence,courier,expires_at}')::timestamptz then
    raise exception 'AUTOMATIC_QUOTE_AUTHORITY_EXPIRED' using errcode = '22023';
  end if;

  -- The existing Matter lifecycle governs both transitions, and its canonical
  -- financial columns remain the source of the invoice projection.
  update public.deals set status = 'quoted' where id = p_matter;
  update public.deals set status = 'awaiting_payment', deal_status = 'awaiting_payment',
    lane = p_quote->>'lane', matter_pricing_type = policy#>>'{evidence,scope,tier}',
    quote_execution_method = p_quote->>'executionMethod', pricing_version = p_quote->>'pricingVersion',
    base_price = (p_quote->>'baseCents')::numeric / 100,
    witness_total = (p_quote->>'witnessCents')::numeric / 100,
    eligible_subtotal = (p_quote->>'eligibleSubtotalCents')::numeric / 100,
    non_discountable_total = (p_quote->>'nonDiscountableCents')::numeric / 100,
    original_total = (p_quote->>'totalCents')::numeric / 100, discount_amount = 0,
    final_total = (p_quote->>'totalCents')::numeric / 100, total_price = (p_quote->>'totalCents')::numeric / 100,
    invoice_subtotal = (p_quote->>'totalCents')::numeric / 100,
    invoice_retainer = (p_quote->>'retainerCents')::numeric / 100,
    amount_due = (p_quote->>'retainerCents')::numeric / 100,
    invoice_balance = (p_quote->>'finalBalanceCents')::numeric / 100,
    currency = 'USD', quote_breakdown = p_quote->'breakdown',
    quote_review_required = false, quote_review_reasons = '[]'::jsonb,
    quote_approved_at = approved_at, quote_approved_by = 'automatic-quote-policy'
  where id = p_matter;

  insert into public.matter_evidence_ledger(
    matter_id, event_type, domain, actor_type, source, provider_event_id, occurred_at, new_value, metadata
  ) values (
    p_matter, 'canonical_automatic_quote_approved', 'pricing', 'system',
    'automatic_quote_policy', operation, approved_at, p_quote,
    jsonb_build_object('policy_id', p_policy, 'policy_version', policy->>'version',
      'approving_founder_id', policy->>'approved_by', 'pricing_version', policy->>'pricing_version')
  ) returning * into event;
  return jsonb_build_object('quote_id', event.id, 'quote_approved_at', approved_at, 'replayed', false);
end;
$$;

revoke all on function public.attest_automatic_quote_amounts(uuid,uuid,uuid,jsonb),
  public.persist_automatic_quote(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.attest_automatic_quote_amounts(uuid,uuid,uuid,jsonb),
  public.persist_automatic_quote(uuid,uuid,jsonb) to service_role;

-- A post-issuance check uses immutable provenance and live revocation checks.
-- The pre-issuance scope resolver intentionally refuses already quoted Matters.
create function public.automatic_quote_still_authorized(d public.deals, issued public.matter_evidence_ledger)
returns boolean
language plpgsql set search_path = ''
as $$
declare
  policy public.matter_evidence_ledger;
  rate public.shippo_shipments;
  evidence jsonb := issued.new_value->'evidence';
  scope jsonb := evidence->'scope';
begin
  if issued.matter_id is distinct from d.id or issued.occurred_at is distinct from d.quote_approved_at
    or issued.event_type is distinct from 'canonical_automatic_quote_approved'
    or issued.source is distinct from 'automatic_quote_policy' or issued.actor_type is distinct from 'system'
    or d.quote_approved_by is distinct from 'automatic-quote-policy'
    or d.pricing_version is distinct from issued.new_value->>'pricingVersion'
    or d.currency is distinct from issued.new_value->>'currency'
    or d.final_total * 100 is distinct from (issued.new_value->>'totalCents')::numeric
    or d.invoice_retainer * 100 is distinct from (issued.new_value->>'retainerCents')::numeric
    or d.invoice_balance * 100 is distinct from (issued.new_value->>'finalBalanceCents')::numeric
    or coalesce(d.discount_amount, 0) <> 0 or nullif(btrim(d.discount_code), '') is not null
    or d.quote_breakdown is distinct from issued.new_value->'breakdown'
    or d.document_type is distinct from scope->>'documentType'
    or d.origin_state is distinct from scope->>'originState'
    or d.destination_country is distinct from scope->>'destinationCountry'
    or lower(d.execution_tier) is distinct from scope->>'tier'
    or d.execution_truth is distinct from scope#>'{facts,execution_truth}'
    or to_jsonb(d.docs_count) is distinct from scope#>'{facts,document_count}'
    or to_jsonb(d.signers) is distinct from scope#>'{facts,signer_count}'
    or to_jsonb(d.witnesses) is distinct from scope#>'{facts,witnesses}'
    or (jsonb_build_array(d.witness_type)->0) is distinct from scope#>'{facts,witness_type}'
    or (jsonb_build_array(d.miles)->0) is distinct from scope#>'{facts,miles}'
    or d.translation is distinct from false or d.after_hours is distinct from false
    or d.urgency is distinct from 'standard' then
    return false;
  end if;

  select * into policy from public.matter_evidence_ledger e
  where e.matter_id = d.id and e.event_type = 'automatic_quote_policy_approved' and e.source = 'automatic_quote_policy'
  order by e.occurred_at desc, e.id desc limit 1;
  if not found or policy.id::text is distinct from issued.metadata->>'policy_id'
    or policy.new_value->'evidence' is distinct from evidence
    or (policy.new_value->>'expires_at')::timestamptz <= clock_timestamp()
    or exists (select 1 from public.matter_evidence_ledger e
      where e.provider_event_id = 'automatic-quote-policy-revoked:' || policy.id)
    or not public.automatic_quote_approver(policy.actor_id) then
    return false;
  end if;

  select * into rate from public.shippo_shipments
  where id = (scope#>>'{courier,evidenceId}')::uuid and matter_id = d.id for share;
  return found and rate.rate_status = 'SHIPPING_RATE_SELECTED'
    and rate.rate_currency = 'USD' and rate.rate_expires_at > clock_timestamp()
    and rate.shippo_rate_id = evidence#>>'{courier,rate_id}'
    and rate.pricing_snapshot_hash = evidence#>>'{courier,snapshot_hash}'
    and rate.client_courier_charge * 100 = (issued.new_value->>'courierChargeCents')::numeric
    and rate.tier_courier_credit * 100 = (issued.new_value->>'tierCreditCents')::numeric
    and rate.provider_rate_amount = (evidence#>>'{courier,provider_rate_amount}')::numeric;
end;
$$;
revoke all on function public.automatic_quote_still_authorized(public.deals,public.matter_evidence_ledger)
  from public, anon, authenticated, service_role;

create or replace function public.current_client_quote_snapshot(p_matter_id uuid)
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  d public.deals;
  terms public.policy_versions;
  quote_id uuid;
begin
  select * into d from public.deals where id = p_matter_id for update;
  if not found or d.status is distinct from 'awaiting_payment'
    or d.quote_review_required is distinct from false or d.quote_approved_at is null
    or nullif(btrim(d.pricing_version), '') is null
    or d.payment_disposition is distinct from 'standard_payment'
    or d.payment_status is distinct from 'unpaid' or d.payment_confirmed is distinct from false
    or coalesce(d.amount_paid, 0) <> 0 or d.payment_observed_at is not null
    or d.currency is distinct from 'USD'
    or d.final_total is null or d.final_total <= 0
    or d.final_total::text in ('NaN', 'Infinity', '-Infinity')
    or round(d.final_total, 2) is distinct from d.final_total
    or d.total_price is distinct from d.final_total
    or d.original_total is null or d.discount_amount is null or d.discount_amount < 0
    or round(d.discount_amount, 2) is distinct from d.discount_amount
    or d.original_total - d.discount_amount is distinct from d.final_total
    or d.invoice_retainer is distinct from round(d.final_total / 2, 2)
    or d.invoice_balance is distinct from d.final_total - d.invoice_retainer
    or d.amount_due is distinct from d.invoice_retainer then
    raise exception 'CLIENT_QUOTE_UNAVAILABLE' using errcode = '22023';
  end if;

  select e.id into quote_id from public.matter_evidence_ledger e
  where e.matter_id = d.id and e.occurred_at = d.quote_approved_at and (
    (e.event_type = 'canonical_quote_approved' and e.source = 'operator_quote_builder')
    or (e.event_type = 'canonical_automatic_quote_approved' and e.source = 'automatic_quote_policy'
      and public.automatic_quote_still_authorized(d, e))
  )
  order by e.id limit 1;
  if quote_id is null then
    raise exception 'CLIENT_QUOTE_UNAVAILABLE' using errcode = '22023';
  end if;

  select * into terms from public.policy_versions
  where policy_type = 'TERMS_OF_SERVICE' and status = 'active' and effective_at <= clock_timestamp()
  for share;
  if not found then
    raise exception 'QUOTE_TERMS_UNAVAILABLE' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'matter_id', d.id, 'quote_id', quote_id, 'quote_version', d.quote_approved_at,
    'pricing_version', d.pricing_version, 'currency', d.currency,
    'total_cents', d.final_total * 100, 'discount_cents', d.discount_amount * 100,
    'retainer_cents', d.invoice_retainer * 100, 'final_balance_cents', d.invoice_balance * 100,
    'terms_id', terms.id, 'terms_version', terms.version, 'terms_sha256', terms.content_sha256,
    'terms_content_reference', terms.content_reference
  );
end;
$$;

create or replace function public.issue_approved_retainer_instruction(
  p_matter_id uuid, p_quote_approved_at timestamptz, p_amount numeric,
  p_reference text, p_url text, p_description text
)
returns table(payment_url text, reference text, amount numeric, currency text,
              description text, payment_status text, existing boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  d public.deals;
  p public.payments;
  row_count integer;
begin
  select * into d from public.deals where id = p_matter_id for update;
  if not found then raise exception 'MATTER_NOT_FOUND' using errcode = 'P0002'; end if;

  if d.status is distinct from 'awaiting_payment'
    or d.quote_review_required is distinct from false
    or d.quote_approved_at is null or d.quote_approved_at is distinct from p_quote_approved_at
    or nullif(btrim(d.quote_approved_by), '') is null
    or nullif(d.execution_truth->>'review_confirmed_by', '') is null
    or nullif(d.execution_truth->>'review_confirmed_at', '') is null
    or not exists (
      select 1 from public.matter_evidence_ledger e where e.matter_id = d.id
        and e.occurred_at = d.quote_approved_at and (
          (e.event_type = 'canonical_quote_approved' and e.source = 'operator_quote_builder')
          or (e.event_type = 'canonical_automatic_quote_approved' and e.source = 'automatic_quote_policy'
            and public.automatic_quote_still_authorized(d, e))
        )
    )
    or d.payment_disposition is distinct from 'standard_payment'
    or d.payment_status is distinct from 'unpaid' or d.payment_confirmed is distinct from false
    or coalesce(d.amount_paid, 0) <> 0
    or d.payment_observed_at is not null or d.payment_attempt_id is not null
    or nullif(btrim(d.wise_transaction_reference), '') is not null
    or d.currency is distinct from 'USD'
    or d.final_total is null or d.final_total <= 0
    or d.final_total::text in ('NaN', 'Infinity', '-Infinity')
    or d.total_price is distinct from d.final_total
    or round(d.final_total, 2) is distinct from d.final_total
    or d.invoice_retainer is distinct from round(d.final_total / 2, 2)
    or d.invoice_balance is distinct from d.final_total - d.invoice_retainer
    or d.amount_due is distinct from d.invoice_retainer
    or p_amount is distinct from d.amount_due
    or d.deal_id is null or p_reference is distinct from d.deal_id || '-R'
    or p_url is null or p_url !~ '^https://(www[.])?(wise[.]com|transferwise[.]com)/'
    or nullif(btrim(p_description), '') is null then
    raise exception 'APPROVED_RETAINER_REQUIRED' using errcode = '22023';
  end if;

  select count(*) into row_count from public.payments r
  where r.matter_id = d.id and r.payment_type = 'retainer';
  if row_count > 0 then
    select * into p from public.payments r
    where r.matter_id = d.id and r.payment_type = 'retainer'
    order by r.id limit 1 for update;
    if row_count <> 1 or p.payment_status is distinct from 'awaiting_payment'
      or p.payment_confirmed is distinct from false
      or p.payment_amount is distinct from d.amount_due
      or p.payment_currency is distinct from d.currency
      or p.wise_reference is distinct from p_reference
      or nullif(p.wise_payment_url, '') is null
      or p.wise_payment_url !~ '^https://(www[.])?(wise[.]com|transferwise[.]com)/'
      or d.wise_reference is distinct from p.wise_reference
      or d.payment_link is distinct from p.wise_payment_url then
      raise exception 'RETAINER_RECONCILIATION_REQUIRED' using errcode = '22023';
    end if;
    return query select p.wise_payment_url, p.wise_reference, p.payment_amount,
      p.payment_currency, p.payment_description, p.payment_status, true;
    return;
  end if;

  if (d.payment_link is not null and d.payment_link <> p_url)
    or (d.wise_reference is not null and d.wise_reference not in (d.deal_id, p_reference))
    or exists (select 1 from public.payments r where r.wise_reference = p_reference) then
    raise exception 'RETAINER_RECONCILIATION_REQUIRED' using errcode = '22023';
  end if;

  insert into public.payments (
    matter_id, wise_payment_url, wise_reference, payment_type, payment_amount,
    payment_currency, payment_description, payment_status, payer_name, payer_email
  ) values (
    d.id, p_url, p_reference, 'retainer', d.amount_due, d.currency,
    p_description, 'awaiting_payment', d.client_name, d.email
  ) returning * into p;

  update public.deals set wise_reference = p.wise_reference, payment_link = p.wise_payment_url
  where id = d.id;

  return query select p.wise_payment_url, p.wise_reference, p.payment_amount,
    p.payment_currency, p.payment_description, p.payment_status, false;
end;
$$;

commit;
